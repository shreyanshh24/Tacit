import { NextResponse } from "next/server";
import {operationReads,databaseError} from "@/lib/workspaceDb";
import { getProjectAgent } from "@/lib/agents/projectAccess";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** List an agent's runs (newest first). */
export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const agent = await getProjectAgent(id, { sample: true });
  if (!agent) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const rows=await operationReads().runs(agent.project_id!,agent.id).catch(databaseError);
  if(rows instanceof Response) return rows;
  const runs = rows.map((r) => ({
    id: r.id,
    status: r.status,
    trigger: r.trigger,
    started_at: r.started_at,
    finished_at: r.finished_at,
    log: r.log,
    result: r.result ? safe(r.result) : null,
    jira_ref: r.jira_ref,
    pr_ref: r.pr_ref,
  }));
  return NextResponse.json({ runs });
}

function safe(s: string): unknown {
  try {
    return JSON.parse(s);
  } catch {
    return { raw: s };
  }
}
