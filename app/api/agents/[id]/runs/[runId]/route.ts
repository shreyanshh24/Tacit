import { NextResponse } from "next/server";
import {operationReads,databaseError} from "@/lib/workspaceDb";
import { getProjectAgent } from "@/lib/agents/projectAccess";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Poll a single run (status + live log + structured result). */
export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string; runId: string }> }
) {
  const { id, runId } = await params;
  const agent = await getProjectAgent(id, { sample: true });
  if (!agent) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const run=await operationReads().run(agent.project_id!,agent.id,Number(runId)).catch(databaseError);
  if(run instanceof Response) return run;
  if (!run) return NextResponse.json({ error: "Not found" }, { status: 404 });

  return NextResponse.json({
    run: {
      id: run.id,
      status: run.status,
      trigger: run.trigger,
      started_at: run.started_at,
      finished_at: run.finished_at,
      log: run.log || "",
      result: run.result ? JSON.parse(run.result) : null,
      tests: run.tests_json ? JSON.parse(run.tests_json) : [],
      steps: run.steps_json ? JSON.parse(run.steps_json) : [],
      jira_ref: run.jira_ref,
      pr_ref: run.pr_ref,
    },
  });
}
