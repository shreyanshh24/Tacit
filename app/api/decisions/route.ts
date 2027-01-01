import {decisionDb,databaseError} from "@/lib/workspaceDb";
import {requireProjectId} from "@/lib/projectScope";
import { NextResponse } from "next/server";
import {featureDb} from "@/lib/workspaceDb";
import { getSession } from "@/lib/session";
import { runExtractForProject } from "@/lib/ingest";
import { friendlyError } from "@/lib/llm";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

/** List decisions extracted for the active project. */
export async function GET() {
  const session = await getSession({ sample: true });
  if (session.projectId === null) return NextResponse.json({ decisions: [] });
  const features=featureDb();
  const project=requireProjectId(session.projectId);
  const store=decisionDb();
  const data=await Promise.all([store.history(project),store.warnings(project)]).catch(databaseError);
  if(data instanceof Response) return data;
  const [rows,warnings]=data;
  const decisions = await Promise.all(rows.map(async (r) => {
    const sourceIds = safeParse(r.source_ids);
    const {sourceReview,sourceReviewState}=await features.decision(project,r.id,sourceIds,r.source_document_id);
    return {
      id: r.id,
      assumptionWarnings: warnings.get(r.id) ?? [],
      version: r.version,
      replaces: r.replaces,
      supersededBy: r.supersededBy,
      changedBy: r.changedBy,
      changedByName: r.changedByName,
      savedByName: r.savedByName,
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
      sourceReviewState,
    };
  }));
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
    return NextResponse.json({ error: friendlyError(e) }, { status: 500 });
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
