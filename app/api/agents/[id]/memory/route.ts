import { NextResponse } from "next/server";
import { getProjectAgent } from "@/lib/agents/projectAccess";
import { getDb } from "@/lib/db";
import { createProjectSourceReview } from "@/lib/sourceAudit";

type SavedDecision = {
  id: number;
  title: string | null;
  decision: string;
  outcome: string | null;
  ts: string | null;
  source_ids: string;
  source_document_id: number | null;
};

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const agent = await getProjectAgent(id);
  if (agent?.type !== "scrum" || agent.project_id == null) {
    return NextResponse.json({ error: "Daily Scrum agent not found." }, { status: 404 });
  }
  const ticket = new URL(req.url).searchParams.get("ticket")?.trim().toUpperCase() ?? "";
  if (!/^[A-Z][A-Z0-9_]*-[1-9]\d*$/.test(ticket)) {
    return NextResponse.json({ error: "Enter a Jira issue key such as TEAM-42." }, { status: 400 });
  }

  const db = getDb();
  const review = createProjectSourceReview(db, agent.project_id);
  const rows = db.prepare(`
    SELECT d.id, d.title, d.decision, d.outcome, d.ts, d.source_ids, d.source_document_id
    FROM decisions d
    WHERE d.project_id = @projectId AND NULLIF(trim(d.decision), '') IS NOT NULL
      AND EXISTS (SELECT 1 FROM json_each(CASE WHEN json_valid(d.source_ids) THEN d.source_ids ELSE '[]' END) ref
        WHERE ref.type = 'text' AND upper(ref.value) = @ticket)
      AND (d.source_document_id IS NULL OR EXISTS (SELECT 1 FROM documents doc
        WHERE doc.id = d.source_document_id AND doc.project_id = d.project_id AND doc.quarantined_at IS NULL))
    ORDER BY datetime(d.ts) DESC, d.id DESC
  `).iterate({ projectId: agent.project_id, ticket }) as Iterable<SavedDecision>;

  const decisions = [];
  for (const row of rows) {
    if (review.savedDecision(row.source_ids, row.source_document_id).length) continue;
    decisions.push({
      id: row.id,
      href: `/decisions?decision=${row.id}`,
      title: row.title || "Untitled decision",
      decision: row.decision.length > 500 ? `${row.decision.slice(0, 497)}…` : row.decision,
      outcome: row.outcome,
      savedAt: row.ts,
    });
    if (decisions.length === 8) break;
  }
  return NextResponse.json({ ticket, decisions }, { headers: { "Cache-Control": "no-store" } });
}
