// Sync files from the active project's local folders and assigned repository.

import fs from "fs";
import path from "path";
import crypto from "crypto";
import {featureDb} from "@/lib/workspaceDb";
import { embed, encodeEmbedding } from "./embeddings";
import { stripTranscript } from "./transcripts";
import { repositoryForProject } from "./projectRepository";
import { inProject } from "./githubAccount";
import { listRepoFiles, getFileContent, validateRepository } from "./github";

import {type Candidate,type SyncedDocument} from "./documentSyncStore";

const DATA_DIR = path.join(process.cwd(), "data");

export interface SyncResult {
  docs: number;
  drive: number;
  transcript: number;
  skipped: number;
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
  const store=featureDb();
  const previous=await store.snapshot(projectId);
  const repo = await repositoryForProject(projectId);
  const local = localInventory(projectId);
  const remote = repo ? await inProject(projectId, repo, async () => {
    await validateRepository(repo);
    return repoInventory(repo);
  }) : null;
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

  const res: SyncResult = { docs: 0, drive: 0, transcript: 0, skipped: 0 };
  const seenHashes = new Set<string>();
  const prepared: (Candidate & { embedding: Buffer })[] = [];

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

    const embedding = encodeEmbedding(await embed(`${c.title}\n${body}`));
    prepared.push({ ...c, content: body, embedding });
    res[c.source]++;
  }

  await store.publish(projectId,previous,prepared,presence);
  return res;
}
