import { NextResponse } from "next/server";
import { getDb, ProjectRow } from "@/lib/db";
import { embed, encodeEmbedding } from "@/lib/embeddings";
import { checkJiraIssueVisibility, fetchJiraIssues } from "@/lib/jira";
import { getSession } from "@/lib/session";
import { logActivity } from "@/lib/activity";
import { refreshJiraLinks } from "@/lib/jiraLinks";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function POST(req: Request) {
  try {
    const { projectKey, confirmedDeletedIssueKeys } = await req.json();
    if (typeof projectKey !== "string" || !projectKey.trim()) {
      return NextResponse.json({ error: "Missing projectKey" }, { status: 400 });
    }
    const upperKey = projectKey.trim().toUpperCase();
    const requested: unknown = confirmedDeletedIssueKeys === undefined ? [] : confirmedDeletedIssueKeys;
    if (!Array.isArray(requested) || !requested.every((key) => typeof key === "string")) {
      return NextResponse.json({ error: "Confirmed deleted tickets must be a list of Jira issue keys." }, { status: 400 });
    }
    const confirmed = [...new Set(requested.map((key: string) => key.trim().toUpperCase()))];
    if (confirmed.some((key) => !key.startsWith(`${upperKey}-`) || !/^[A-Z][A-Z0-9_]*-[1-9]\d*$/.test(key))) {
      return NextResponse.json({ error: "Confirmed deleted tickets must belong to the Jira project being imported." }, { status: 400 });
    }

    const db = getDb();
    const session = await getSession();
    if (session.projectId === null) {
      return NextResponse.json({ error: "No active project." }, { status: 400 });
    }

    const project = db.prepare("SELECT * FROM projects WHERE id = ? AND team_id = ?")
      .get(session.projectId, session.teamId) as ProjectRow | undefined;
    if (!project || project.owner_member_id !== session.memberId) {
      return NextResponse.json(
        { error: "Only the project owner can connect Jira for this project." },
        { status: 403 }
      );
    }

    const conn = {
      baseUrl: project.jira_base_url ?? undefined,
      email: project.jira_email ?? undefined,
      token: project.jira_token ?? undefined,
    };
    if (confirmed.length && !(conn.baseUrl && conn.email && conn.token)) {
      return NextResponse.json({ error: "Connect Jira for this project before confirming ticket deletions." }, { status: 400 });
    }
    // Snapshot the rows before Jira calls so this request never removes a newly imported version.
    const candidates = confirmed.length ? db.prepare(`SELECT id, source_id FROM documents
      WHERE project_id = ? AND source = 'jira' AND source_deleted_at IS NULL
        AND source_id IN (SELECT value FROM json_each(?))`)
      .all(project.id, JSON.stringify(confirmed)) as { id: number; source_id: string }[] : [];
    const issues = await fetchJiraIssues(projectKey, conn);
    const seen = new Set(issues.map((issue) => issue.source_id));
    for (const key of confirmed) {
      const visibility = seen.has(key) ? "visible" : await checkJiraIssueVisibility(key, conn);
      if (visibility === "visible") {
        return NextResponse.json({ error: `${key} is still visible in Jira. No deletions were applied.` }, { status: 409 });
      }
      if (visibility === "unverified") {
        return NextResponse.json({ error: `Could not check ${key} in Jira. No deletions were applied.` }, { status: 502 });
      }
    }
    const activeTicket = `d.project_id = @project_id AND d.source = 'jira' AND d.source_id = @source_id
      AND d.quarantined_at IS NULL AND d.superseded_at IS NULL`;
    const cited = `EXISTS (SELECT 1 FROM decisions WHERE project_id = d.project_id AND source_document_id = d.id)`;
    const unchanged = db.prepare(`SELECT d.id FROM documents d WHERE ${activeTicket}
      AND d.title IS @title AND d.author IS @author AND d.ts IS @ts AND d.content = @content
      ORDER BY ${cited} DESC, d.id DESC LIMIT 1`);
    const replaced = `${activeTicket} AND d.id IS NOT @keepId`;
    const archive = db.prepare(`UPDATE documents AS d SET superseded_at = datetime('now')
      WHERE ${replaced} AND ${cited}`);
    const remove = db.prepare(`DELETE FROM documents AS d WHERE ${replaced}`);
    const confirmedRow = "d.id = @id AND d.project_id = @project_id AND d.source = 'jira' AND d.source_id = @source_id";
    const archiveDeleted = db.prepare(`UPDATE documents AS d SET
      superseded_at = COALESCE(d.superseded_at, datetime('now')),
      source_deleted_at = @confirmedAt
      WHERE ${confirmedRow} AND d.source_deleted_at IS NULL AND (d.quarantined_at IS NOT NULL OR ${cited})`);
    const removeDeleted = db.prepare(`DELETE FROM documents AS d WHERE ${confirmedRow} AND d.source_deleted_at IS NULL`);
    const clearDeletion = db.prepare(`UPDATE documents SET source_deleted_at = NULL
      WHERE project_id = @project_id AND source = 'jira' AND source_id = @source_id AND source_deleted_at IS NOT NULL`);
    const recordDeletion = db.prepare(`INSERT OR IGNORE INTO jira_issue_deletions (project_id, issue_key, confirmed_at)
      SELECT @project_id, @source_id, @confirmedAt
      WHERE EXISTS (SELECT 1 FROM projects WHERE id = @project_id)
        AND NOT EXISTS (SELECT 1 FROM documents d WHERE ${activeTicket})`);
    const clearRecordedDeletion = db.prepare(`DELETE FROM jira_issue_deletions
      WHERE project_id = @project_id AND issue_key = @source_id`);
    const updateEmbedding = db.prepare("UPDATE documents SET embedding = @embedding WHERE id = @keepId");
    const insert = db.prepare(
      `INSERT INTO documents (source, source_id, author, ts, title, content, embedding, project_id, member_id)
       VALUES (@source, @source_id, @author, @ts, @title, @content, @embedding, @project_id, @member_id)`
    );

    const replaceIssue = db.transaction((doc: (typeof issues)[number], embedding: Buffer) => {
      const row = {
        ...doc,
        embedding,
        project_id: project.id,
        member_id: session.memberId,
      };
      const keep = unchanged.get(row) as { id: number } | undefined;
      const replacement = { ...row, keepId: keep?.id ?? null };
      clearDeletion.run(row);
      clearRecordedDeletion.run(row);
      archive.run(replacement);
      // Archived citations no longer match the active-ticket filter.
      remove.run(replacement);
      if (keep) updateEmbedding.run(replacement);
      else insert.run(row);
    });
    const embeddings: Buffer[] = [];
    for (const doc of issues) {
      embeddings.push(encodeEmbedding(await embed(`${doc.title}\n${doc.content}`)));
    }
    const inserted = issues.length;

    const retired = db.transaction(() => {
      const current = db.prepare(`SELECT 1 FROM projects WHERE id=@id AND team_id=@team_id
        AND owner_member_id=@owner_member_id AND jira_project_key IS @jira_project_key
        AND jira_base_url IS @jira_base_url AND jira_email IS @jira_email AND jira_token IS @jira_token`).get(project);
      if (!current) return null;
      // Publish the documents and their links together, after all async work.
      issues.forEach((doc,i) => replaceIssue(doc, embeddings[i]));
      const keys = new Set<string>();
      const confirmedAt = new Date().toISOString();
      for (const candidate of candidates) {
        const row = { ...candidate, project_id: project.id, confirmedAt };
        const archived = archiveDeleted.run(row).changes;
        const removed = removeDeleted.run(row).changes;
        if (archived || removed) keys.add(candidate.source_id);
      }
      for (const source_id of confirmed) recordDeletion.run({ project_id: project.id, source_id, confirmedAt });
      db.prepare("UPDATE projects SET jira_project_key = ? WHERE id = ?").run(upperKey, project.id);
      refreshJiraLinks(db, project.id, upperKey, issues, confirmed);
      return keys.size;
    }).immediate();
    if (retired === null) {
      return NextResponse.json({ error: "Project or Jira connection changed. Import again." }, { status: 409 });
    }

    await logActivity({
      type: "jira_import",
      title: `Imported ${inserted} issue${inserted === 1 ? "" : "s"} from Jira (${upperKey})`,
      detail: `Live connector · project ${upperKey}`,
      ref: upperKey,
    });

    return NextResponse.json({
      success: true,
      documentsInserted: inserted,
      documentsRetired: retired,
      projectKey: upperKey,
    });
  } catch (e) {
    console.error(e);
    return NextResponse.json({ error: String((e as Error).message ?? e) }, { status: 500 });
  }
}
