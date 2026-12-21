import { NextResponse } from "next/server";
import { getDb, type DecisionRow, type DocumentRow } from "@/lib/db";
import { getSession } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type SourceRow = Pick<DocumentRow,
  "id" | "source" | "source_id" | "title" | "author" | "ts" | "content" |
  "linked_jira_key" | "linked_jira_url"
> & { quarantined_at: string | null; superseded_at: string | null; source_deleted_at: string | null };

const columns = `id, source, source_id, title, author, ts, content, linked_jira_key, linked_jira_url,
  quarantined_at, superseded_at, source_deleted_at`;

function sourcePaths(value: string | null): string[] {
  try {
    const paths: unknown = JSON.parse(value ?? "[]");
    return Array.isArray(paths)
      ? [...new Set(paths.filter((path): path is string => typeof path === "string" && !!path.trim()))]
      : [];
  } catch {
    return [];
  }
}

/** Match a saved citation within its decision's project and return only presentation fields. */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { projectId } = await getSession();
  const { id } = await params;
  const decisionId = Number(id);
  const ref = new URL(req.url).searchParams.get("ref");
  const headers = { "Cache-Control": "no-store" };
  const unavailable = () => NextResponse.json({ error: "This saved source is unavailable in this project." }, {
    status: 404, headers,
  });
  if (projectId === null || !Number.isSafeInteger(decisionId) || decisionId <= 0 || !ref) return unavailable();

  const db = getDb();
  const decision = db.prepare(`
    SELECT source_ids, source_document_id FROM decisions WHERE id = ? AND project_id = ?
  `).get(decisionId, projectId) as Pick<DecisionRow, "source_ids" | "source_document_id"> | undefined;
  if (!decision) return unavailable();
  const paths = sourcePaths(decision.source_ids);
  if (!paths.includes(ref)) return unavailable();

  let document: SourceRow | undefined;
  if (decision.source_document_id !== null) {
    // An exact reference must never resolve to a replacement that shares its path.
    document = db.prepare(`
      SELECT ${columns} FROM documents WHERE project_id = ? AND id = ?
    `).get(projectId, decision.source_document_id) as SourceRow | undefined;
    if (!document || (document.source_id?.trim() ? document.source_id : String(document.id)) !== ref) return unavailable();
  } else {
    const matches = db.prepare(`
      SELECT ${columns} FROM documents WHERE project_id = ? AND source_id = ? AND superseded_at IS NULL LIMIT 2
    `).all(projectId, ref) as SourceRow[];
    if (matches.length > 1) {
      return NextResponse.json({ error: "Multiple documents match this saved source path." }, { status: 409, headers });
    }
    document = matches[0];
  }

  if (!document) return unavailable();
  if (document.quarantined_at !== null) {
    return NextResponse.json({ error: "This source is quarantined and cannot be opened." }, { status: 409, headers });
  }
  return NextResponse.json({
    projectId,
    document: {
      document_id: document.id,
      source_id: ref,
      source: document.source,
      title: document.title ?? ref,
      author: document.author,
      ts: document.ts,
      content: document.content,
      superseded_at: document.superseded_at,
      source_deleted_at: document.source_deleted_at,
      linked_jira_key: document.linked_jira_key,
      linked_jira_url: document.linked_jira_url && /^https?:\/\//i.test(document.linked_jira_url)
        ? document.linked_jira_url : null,
    },
  }, { headers });
}
