import { NextResponse } from "next/server";
import { getProjectAgent } from "@/lib/agents/projectAccess";
import { normalizeScrumTicket } from "@/lib/agents/scrumDecisionMemory";
import {decisionDb,databaseError} from "@/lib/workspaceDb";
import {requireProjectId} from "@/lib/projectScope";

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const agent = await getProjectAgent(id);
  if (agent?.type !== "scrum" || agent.project_id == null) {
    return NextResponse.json({ error: "Daily Scrum agent not found." }, { status: 404 });
  }
  const ticket = normalizeScrumTicket(new URL(req.url).searchParams.get("ticket") ?? "");
  if (!ticket) {
    return NextResponse.json({ error: "Enter a Jira issue key such as TEAM-42." }, { status: 400 });
  }

  const matches=await decisionDb().memory(requireProjectId(agent.project_id),[ticket]).catch(databaseError);
  if(matches instanceof Response) return matches;
  const decisions = matches
    .map(({ entry, relatedVia }) => ({ ...entry, relatedVia }));
  return NextResponse.json({ ticket, decisions }, { headers: { "Cache-Control": "no-store" } });
}
