import { NextResponse } from "next/server";
import { workspaceDb, databaseError } from "@/lib/workspaceDb";
import { getSession } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function activeProject() {
  const {teamId, memberId, projectId} = await getSession({ sample: true });
  return teamId && memberId && projectId ? {teamId,memberId,projectId} : null;
}

export async function GET() {
  const scope = await activeProject();
  if (!scope) return NextResponse.json({ conversations: [] });
  try {
    return NextResponse.json({ conversations: await workspaceDb().conversations(scope) });
  } catch (error) { return databaseError(error); }
}

export async function POST() {
  const scope = await activeProject();
  if (!scope) return NextResponse.json({ error: "No active project." }, { status: 400 });
  try {
    return NextResponse.json({ id: await workspaceDb().createConversation(scope) });
  } catch (error) { return databaseError(error); }
}
