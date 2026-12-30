import { NextResponse } from "next/server";
import { workspaceDb, databaseError } from "@/lib/workspaceDb";
import { getSession } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const session = await getSession();
  if (!session.teamId) return NextResponse.json({ projects: [] });
  try {
    return NextResponse.json({ projects: await workspaceDb().projects(session.teamId) });
  } catch (error) { return databaseError(error); }
}

export async function POST(req: Request) {
  const session = await getSession();
  if (!session.teamId || !session.memberId) {
    return NextResponse.json(
      { error: "You must be logged in to a team as a member to create a project." },
      { status: 401 }
    );
  }
  const { name } = await req.json();
  if (!name || typeof name !== "string" || !name.trim()) {
    return NextResponse.json({ error: "Project name is required" }, { status: 400 });
  }
  try {
    const project = await workspaceDb().createProject(
      {teamId:session.teamId, memberId:session.memberId}, name.trim()
    );
    return NextResponse.json({ project });
  } catch (error) { return databaseError(error); }
}
