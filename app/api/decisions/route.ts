import { assumptionWarnings } from "@/lib/assumptionChanges";
import { NextResponse } from "next/server";
import { getDb, DecisionRow } from "@/lib/db";
import { getSession } from "@/lib/session";
import { runExtractForProject } from "@/lib/ingest";
import { friendlyGeminiError } from "@/lib/gemini";
import { createProjectSourceReview } from "@/lib/sourceAudit";
import { createSourceReviewStateReader } from "@/lib/sourceReviewAcknowledgments";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

/** List decisions extracted for the active project. */
export async function GET() {
  const session = await getSession();
  if (session.projectId === null) return NextResponse.json({ decisions: [] });
  const db = getDb();
  const rows = db.prepare(`
    SELECT d.*, COALESCE(v.version,1) AS version, v.previous_id AS replaces,
      successor.decision_id AS supersededBy, v.changed_by AS changedBy, m.name AS changedByName,
      v.changed_at AS changedAt, v.reason AS changeReason
    FROM decisions d
    LEFT JOIN decision_versions v ON v.project_id=d.project_id AND v.decision_id=d.id
    LEFT JOIN decision_versions successor ON successor.project_id=d.project_id AND successor.previous_id=d.id
    LEFT JOIN projects p ON p.id=d.project_id
    LEFT JOIN members m ON m.id=v.changed_by AND m.team_id=p.team_id
    WHERE d.project_id=? ORDER BY COALESCE(v.changed_at,d.ts) DESC,d.id DESC`)
    .all(session.projectId) as (DecisionRow & {
      version:number; replaces:number|null; supersededBy:number|null; changedBy:number|null;
      changedByName:string|null; changedAt:string|null; changeReason:string|null;
    })[];

  const review = createProjectSourceReview(db, session.projectId);
  const readReviewState = createSourceReviewStateReader(db, session.projectId, "decision");
  const warnings = assumptionWarnings(db, session.projectId);
  const decisions = rows.map((r) => {
    const sourceIds = safeParse(r.source_ids);
    const sourceReview = review.decision(sourceIds, r.source_document_id);
    return {
      id: r.id,
      assumptionWarnings: warnings.get(r.id) ?? [],
      version: r.version,
      replaces: r.replaces,
      supersededBy: r.supersededBy,
      changedBy: r.changedBy,
      changedByName: r.changedByName,
      changedAt: r.changedAt,
      changeReason: r.changeReason,
      title: r.title,
      decision: r.decision,
      reasoning: r.reasoning,
      outcome: r.outcome,
      ts: r.ts,
      alternatives: safeParse(r.alternatives),
      people: safeParse(r.people),
      source_ids: sourceIds,
      source_document_id: r.source_document_id,
      sourceReview,
      sourceReviewState: readReviewState(r.id, sourceReview),
    };
  });
  return NextResponse.json({ decisions });
}

/** (Re)run extraction over the active project's documents. */
export async function POST() {
  try {
    const session = await getSession();
    if (!session.projectId) {
      return NextResponse.json({ error: "No active project." }, { status: 400 });
    }
    const result = await runExtractForProject(session.projectId);
    return NextResponse.json({ ok: true, ...result });
  } catch (e) {
    console.error(e);
    return NextResponse.json({ error: friendlyGeminiError(e) }, { status: 500 });
  }
}

function safeParse(s: string | null): unknown[] {
  if (!s) return [];
  try {
    const v = JSON.parse(s);
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}
