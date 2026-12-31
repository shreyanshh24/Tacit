import { NextResponse } from "next/server";
import {operationsDb,operationReads,databaseError,featureDb} from "@/lib/workspaceDb";
import { unscheduleAgent } from "@/lib/agents/scheduler";
import { getSession } from "@/lib/session";
import { getProjectAgent } from "@/lib/agents/projectAccess";
import { agentProviderLabel } from "@/lib/agents/provider";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Get a single agent with its recent run history (no per-run log). */
export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const agent = await getProjectAgent(id, { sample: true });
  if (!agent) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const runs=await operationReads().runs(agent.project_id!,agent.id).catch(databaseError);
  if(runs instanceof Response) return runs;

  return NextResponse.json({
    agent: {
      id: agent.id,
      type: agent.type,
      name: agent.name,
      config: agent.config ? JSON.parse(agent.config) : {},
      enabled: !!agent.enabled,
      schedule_cron: agent.schedule_cron,
      provider: agentProviderLabel(agent.type),
    },
    runs: runs.map((r) => ({
      id: r.id,
      status: r.status,
      trigger: r.trigger,
      started_at: r.started_at,
      finished_at: r.finished_at,
      result: r.result ? JSON.parse(r.result) : null,
      jira_ref: r.jira_ref,
      pr_ref: r.pr_ref,
    })),
  });
}

/** Delete an agent (and stop any schedule). */
export async function DELETE(
  _req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const agent = await getProjectAgent(id);
  if (!agent) return NextResponse.json({ error: "Not found" }, { status: 404 });
  if(!await featureDb().owns(await getSession()))
    return NextResponse.json({error:"Only the project owner can delete an agent."},{status:403});
  if(!await operationsDb().remove(agent.project_id!,agent.id))
    return NextResponse.json({error:"Cannot delete an agent with a running job or saved review evidence."},{status:409});
  unscheduleAgent(agent.id);
  return NextResponse.json({ ok: true });
}
