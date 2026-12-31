import { NextResponse } from "next/server";
import { workspaceDb, databaseError, teamDb } from "@/lib/workspaceDb";
import { mayCreateProjects } from "@/lib/hosted";
import { getSession } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const session = await getSession();
  if (!session.teamId) return NextResponse.json({ projects: [] });
  try {
    // Your own projects, wherever you are now, then the ones you joined.
    const home = session.memberId ? await teamDb().home(session.memberId) : undefined;
    const own = await workspaceDb().projects(home?.teamId ?? session.teamId);
    return NextResponse.json({ projects: home ? [...own, ...await teamDb().joined(home.memberId)] : own });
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
    // A new project always belongs to the person making it, even while they
    // have someone else's project open.
    const home = await teamDb().home(session.memberId);
    if (!home) throw new Error("Invalid membership");
    if (!mayCreateProjects(home.email))
      return NextResponse.json({ error: "Ask the owner of a project for its code, then join it." }, { status: 403 });
    const project = await workspaceDb().createProject(
      {teamId:home.teamId, memberId:home.memberId}, name.trim()
    );
    return NextResponse.json({ project });
  } catch (error) { return databaseError(error); }
}
