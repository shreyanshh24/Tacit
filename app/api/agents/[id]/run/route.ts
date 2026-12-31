import { NextResponse } from "next/server";
import { startAgentRun } from "@/lib/agents/runner";
import { runHostedJobs } from "@/lib/agents/hostedRun";
import { getProjectAgent } from "@/lib/agents/projectAccess";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * Kick off an agent run in the background and return its run id immediately.
 * The client navigates to the agent's page and polls the run to watch it live.
 */
export async function POST(
  _req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  try {
    const agent = await getProjectAgent(id);
    if (!agent) return NextResponse.json({ error: "Not found" }, { status: 404 });
    const runId = await startAgentRun(agent.id, "manual");
    runHostedJobs();
    return NextResponse.json({ runId });
  } catch (e) {
    return NextResponse.json(
      { error: String((e as Error).message ?? e) },
      { status: 500 }
    );
  }
}
