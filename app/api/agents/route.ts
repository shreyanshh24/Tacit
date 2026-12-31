import { NextResponse } from "next/server";
import {operationsDb,operationReads,databaseError} from "@/lib/workspaceDb";
import { getSession } from "@/lib/session";
import { repositoryForProject } from "@/lib/projectRepository";
import { isAgentColor } from "@/lib/agentColors";
import { hosted, runsHosted } from "@/lib/hosted";
import { scheduleAgent, initScheduler } from "@/lib/agents/scheduler";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** List agents for the active project, each with its latest run. */
export async function GET() {
  const session = await getSession({ sample: true });
  if (session.projectId === null) return NextResponse.json({ agents: [] });
  await initScheduler();
  const store=operationReads();
  const data=await Promise.all([store.agents(session.projectId),store.latest(session.projectId)]).catch(databaseError);
  if(data instanceof Response) return data;
  const [agents,recent]=data;
  const lastRun=new Map(recent.map(r=>[r.agent_id,r]));
  const out = agents.map((a) => {
    const run=lastRun.get(a.id);
    return {
      id: a.id,
      type: a.type,
      name: a.name,
      config: a.config ? JSON.parse(a.config) : {},
      enabled: !!a.enabled,
      schedule_cron: a.schedule_cron,
      last_run: run
        ? {
            id: run.id,
            status: run.status,
            started_at: run.started_at,
            finished_at: run.finished_at,
            result: run.result ? JSON.parse(run.result) : null,
            jira_ref: run.jira_ref,
            pr_ref: run.pr_ref,
          }
        : null,
    };
  });
  return NextResponse.json({ agents: out });
}

/** Create an agent. */
export async function POST(req: Request) {
  const session = await getSession();
  if (session.projectId === null) {
    return NextResponse.json({ error: "No active project." }, { status: 400 });
  }
  const body = await req.json();
  const type = String(body?.type || "");
  if (!["scrum", "tester", "pr_security", "pr_quality"].includes(type)) {
    return NextResponse.json({ error: "Invalid agent type" }, { status: 400 });
  }
  if (hosted() && !runsHosted(type))
    return NextResponse.json({ error: "This agent runs only on your own computer." }, { status: 400 });
  // New agents wait for someone to read the result unless this is switched on.
  const post = body?.config?.post === true;
  const color = body?.config?.color;
  if (body?.config) delete body.config.color;
  if (type === "pr_quality") {
    const repo = await repositoryForProject(session.projectId);
    const prNumber = body.config?.prNumber;
    if (!repo || body.config?.repo !== repo || !Number.isSafeInteger(prNumber) || prNumber < 1 || body.schedule_cron)
      return NextResponse.json({error:"Select an open PR from this project."}, {status:400});
    // Quoting private decisions on GitHub is opt-in.
    body.config = {repo, prNumber, ...(body.config.decisionDetails === true ? {decisionDetails:true} : {})};
  }
  body.config = {...body.config, post};
  // Chosen once, when the agent is made.
  if (isAgentColor(color)) body.config = {...body.config, color};
  const row=await operationsDb().create(session.projectId,type,body?.name||defaultName(type),
    JSON.stringify(body?.config??{}),body?.schedule_cron||null);
  const id=row.id;
  if (row.schedule_cron) scheduleAgent(row);
  return NextResponse.json({ id });
}

function defaultName(type: string): string {
  if (type === "pr_quality") return "PR Quality";
  return type === "scrum"
    ? "Daily Scrum"
    : type === "tester"
      ? "Ticket Tester"
      : "PR Security Review";
}
