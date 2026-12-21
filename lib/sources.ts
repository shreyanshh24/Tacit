// Sync files from the active project's local folders and assigned repository.

import fs from "fs";
import path from "path";
import crypto from "crypto";
import { getDb } from "./db";
import { embed } from "./embeddings";
import { stripTranscript } from "./transcripts";
import { listRepoFiles, getFileContent } from "./github";

const DATA_DIR = path.join(process.cwd(), "data");

/** Server-owned repository bindings. Project members cannot bind a repo via the API. */
function repositoryForProject(projectId: number): string | undefined {
  const raw = process.env.TACIT_SOURCE_REPOSITORIES?.trim();
  if (!raw) return;
  const bindings: unknown = JSON.parse(raw);
  if (!bindings || typeof bindings !== "object" || Array.isArray(bindings)) {
    throw new Error("TACIT_SOURCE_REPOSITORIES must map project IDs to owner/repo names.");
  }
  const assigned = new Set<string>();
  let repo: string | undefined;
  for (const [key, value] of Object.entries(bindings)) {
    if (!/^[1-9]\d*$/.test(key) ||
        typeof value !== "string" || !/^[a-z\d](?:[a-z\d-]*[a-z\d])?\/[a-z\d_.-]+$/i.test(value) ||
        [".", ".."].includes(value.split("/")[1])) {
      throw new Error("TACIT_SOURCE_REPOSITORIES contains an invalid project ID or repository name.");
    }
    const normalized = value.toLowerCase();
    if (assigned.has(normalized)) throw new Error("A sync repository must belong to only one project.");
    assigned.add(normalized);
    if (key === String(projectId)) repo = normalized;
  }
  return repo;
}

export interface SyncResult {
  docs: number;
  drive: number;
  transcript: number;
  skipped: number;
}

interface Candidate {
  source: "drive" | "transcript" | "docs";
  source_id: string;
  title: string;
  content: string;
  ts: string;
}

interface SyncedDocument {
  id: number;
  source: Candidate["source"];
  source_id: string;
  source_deleted_at: string | null;
}

/** First markdown H1 as a title, else the filename stem. */
function titleFrom(content: string, fallback: string): string {
  const m = content.match(/^#\s+(.+)$/m);
  return (m?.[1] || fallback).trim().slice(0, 160);
}

/** Collect regular text files without following symlinks or junctions. */
function walk(dir: string, unscanned: string[]): string[] {
  const stat = fs.lstatSync(dir, { throwIfNoEntry: false });
  if (!stat) return [];
  if (!stat.isDirectory()) {
    unscanned.push(dir);
    return [];
  }
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(p, unscanned));
    else if (entry.isFile() && /\.(md|txt|vtt|srt)$/i.test(entry.name)) out.push(p);
    else if (!entry.isFile()) unscanned.push(p);
  }
  return out;
}

/** Read only data/projects/<id> and reject links in the path leading to it. */
function localInventory(projectId: number): { candidates: Candidate[]; unscanned: string[] } {
  const projectsDir = path.join(DATA_DIR, "projects");
  const root = path.join(projectsDir, String(projectId));
  for (const dir of [DATA_DIR, projectsDir, root]) {
    const stat = fs.lstatSync(dir, { throwIfNoEntry: false });
    if (!stat) return { candidates: [], unscanned: [] };
    if (!stat.isDirectory()) return { candidates: [], unscanned: [""] };
  }
  const candidates: Candidate[] = [];
  const unscanned: string[] = [];
  const relative = (file: string) => path.relative(root, file).split(path.sep).join("/");

  for (const [folder, source] of [["docs", "drive"], ["transcripts", "transcript"]] as const) {
    for (const file of walk(path.join(root, folder), unscanned)) {
      const raw = fs.readFileSync(file, "utf8");
      const content = source === "transcript" ? stripTranscript(raw) : raw;
      candidates.push({
        source,
        source_id: relative(file),
        title: titleFrom(content, path.basename(file)),
        content,
        ts: new Date().toISOString().slice(0, 10),
      });
    }
  }

  return { candidates, unscanned: unscanned.map(relative) };
}

/** Fetch the assigned repository's docs/ tree on main as candidates. */
async function repoInventory(repo: string): Promise<{ present: Set<string>; candidates: Candidate[] }> {
  const files = (await listRepoFiles("main", repo, { requireComplete: true })).filter(
    (p) => p.startsWith("docs/") && /\.md$/i.test(p)
  );
  const present = new Set<string>();
  const candidates: Candidate[] = [];
  for (const p of files) {
    const sourceId = `github:${repo}/${p}`;
    present.add(sourceId);
    const content = await getFileContent(p, "main", repo);
    if (!content) continue;
    candidates.push({
      source: "docs",
      source_id: sourceId,
      title: titleFrom(content, path.basename(p)),
      content,
      ts: new Date().toISOString().slice(0, 10),
    });
  }
  return { present, candidates };
}

/**
 * (Re)ingest all non-Jira knowledge sources into the project's memory.
 * Sync by source path, retaining older versions cited by decisions.
 */
export async function syncSources(projectId: number): Promise<SyncResult> {
  if (!Number.isSafeInteger(projectId) || projectId <= 0) throw new Error("Invalid project ID.");
  const db = getDb();
  const projectExists = db.prepare("SELECT 1 FROM projects WHERE id = ?");
  if (!projectExists.get(projectId)) throw new Error("Project not found.");
  // A scan must not retire rows imported by a different sync while it was running.
  const previous = db.prepare(`SELECT id, source, source_id, source_deleted_at FROM documents
    WHERE project_id = ? AND source_id IS NOT NULL
      AND (sync_origin = 'project_sync' OR superseded_at IS NOT NULL)`)
    .all(projectId) as SyncedDocument[];
  const repo = repositoryForProject(projectId);
  const local = localInventory(projectId);
  const remote = repo ? await repoInventory(repo) : null;
  const localPaths = new Set(local.candidates.map((doc) => doc.source_id));
  function presence({ source, source_id: sourceId }: SyncedDocument): "present" | "missing" | "unknown" {
    if (source === "docs") {
      if (!remote || !sourceId.startsWith(`github:${repo}/docs/`)) return "unknown";
      return remote.present.has(sourceId) ? "present" : "missing";
    }
    const folder = source === "drive" ? "docs/" : "transcripts/";
    if (localPaths.has(sourceId)) return "present";
    if (!sourceId.startsWith(folder) ||
        local.unscanned.some((prefix) => !prefix || sourceId === prefix || sourceId.startsWith(`${prefix}/`))) {
      return "unknown";
    }
    return "missing";
  }

  const insert = db.prepare(
    `INSERT INTO documents (source, source_id, author, ts, title, content, embedding, project_id, sync_origin)
     VALUES (@source, @source_id, @author, @ts, @title, @content, @embedding, @project_id, 'project_sync')`
  );
  const activeSource = `d.project_id = @project_id AND d.source = @source AND d.source_id = @source_id
    AND d.quarantined_at IS NULL AND d.superseded_at IS NULL`;
  const cited = `EXISTS (SELECT 1 FROM decisions WHERE project_id = d.project_id AND source_document_id = d.id)`;
  const unchanged = db.prepare(`SELECT d.id FROM documents d WHERE ${activeSource}
    AND d.sync_origin = 'project_sync' AND d.content = @content AND d.title = @title
    ORDER BY ${cited} DESC, d.id DESC LIMIT 1`);
  const replaced = `${activeSource} AND d.id IS NOT @keepId
    AND (d.source <> 'transcript' OR d.sync_origin = 'project_sync' OR d.content = @content)`;
  const supersede = db.prepare(`UPDATE documents AS d SET superseded_at = datetime('now')
    WHERE ${replaced} AND ${cited}`);
  const remove = db.prepare(`DELETE FROM documents AS d WHERE ${replaced}`);
  const existingRow = "d.project_id = @project_id AND d.id = @id";
  const archiveMissing = db.prepare(`UPDATE documents AS d SET
    superseded_at = COALESCE(d.superseded_at, datetime('now')),
    source_deleted_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    WHERE ${existingRow} AND d.source_deleted_at IS NULL
      AND (d.superseded_at IS NOT NULL OR d.quarantined_at IS NOT NULL OR ${cited})`);
  const removeMissing = db.prepare(`DELETE FROM documents AS d WHERE ${existingRow} AND d.superseded_at IS NULL`);
  const clearDeletion = db.prepare(`UPDATE documents AS d SET source_deleted_at = NULL WHERE ${existingRow}`);

  const res: SyncResult = { docs: 0, drive: 0, transcript: 0, skipped: 0 };
  const seenHashes = new Set<string>();
  const prepared: (Candidate & { embedding: string })[] = [];

  for (const c of [...local.candidates, ...(remote?.candidates ?? [])]) {
    const body = c.content.trim();
    if (!body) {
      res.skipped++;
      continue;
    }
    const hash = crypto.createHash("sha1").update(body).digest("hex");
    if (seenHashes.has(hash)) {
      res.skipped++;
      continue;
    }
    seenHashes.add(hash);

    const embedding = JSON.stringify(await embed(`${c.title}\n${body}`));
    prepared.push({ ...c, content: body, embedding });
    res[c.source]++;
  }

  db.transaction(() => {
    if (!projectExists.get(projectId)) throw new Error("Project not found.");
    for (const doc of previous) {
      const state = presence(doc);
      const row = { project_id: projectId, id: doc.id };
      if (state === "missing" && !doc.source_deleted_at) {
        archiveMissing.run(row);
        removeMissing.run(row);
      } else if (state === "present" && doc.source_deleted_at) {
        clearDeletion.run(row);
      }
    }
    for (const doc of prepared) {
      const row = { ...doc, author: null, project_id: projectId };
      const keep = unchanged.get(row) as { id: number } | undefined;
      const replacement = { ...row, keepId: keep?.id ?? null };
      // Superseded rows no longer match the active-source predicate used by remove.
      supersede.run(replacement);
      remove.run(replacement);
      if (!keep) insert.run(row);
    }
  }).immediate();
  return res;
}
