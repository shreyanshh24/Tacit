import { NextResponse } from "next/server";
import { accessDb, workspaceDb, databaseError, teamDb } from "@/lib/workspaceDb";
import { demoMode, getSession } from "@/lib/session";
import { accepted, isAdmin } from "@/lib/access";
import { createsProjects } from "@/lib/projectAccess";
import { hosted } from "@/lib/hosted";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const session = await getSession();
  if (!session.teamId) return NextResponse.json({ projects: [] });
  try {
    // Your own projects, wherever you are now, then the ones you joined.
    const home = session.memberId ? await teamDb().home(session.memberId) : undefined;
    const own = await workspaceDb().projects(home?.teamId ?? session.teamId);
    if (!home) return NextResponse.json({ projects: own });
    const joined = await teamDb().joined(home.memberId);
    if (!hosted()) return NextResponse.json({ projects: [...own, ...joined] });
    // The sample has its own button. Someone without access keeps their projects, closed.
    const [gate, sample] = await Promise.all([accessDb().gate(home.memberId, null), accessDb().sample()]);
    return NextResponse.json({ sample: !!sample,
      projects: [...(gate && accepted(gate.email, gate.status) ? own : []), ...joined.filter(p => p.id !== sample)] });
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
    // Demo members have no role to pick.
    if (!createsProjects(home.job) && !await demoMode())
      return NextResponse.json({ error: "Only project managers can create projects. Join one with its code instead." }, { status: 403 });
    if (hosted()) {
      const gate = await accessDb().gate(home.memberId, null);
      if (!gate || !accepted(gate.email, gate.status))
        return NextResponse.json({ error: "Ask for access first. You can still join a project with its code." }, { status: 403 });
      const { room, limit } = await accessDb().mayAddProject(gate.email, home.teamId);
      if (!room && !isAdmin(gate.email))
        return NextResponse.json({ error: `You can have ${limit} ${limit === 1 ? "project" : "projects"}. Delete one in its Settings to make room.` }, { status: 403 });
    }
    const project = await workspaceDb().createProject(
      {teamId:home.teamId, memberId:home.memberId}, name.trim()
    );
    return NextResponse.json({ project });
  } catch (error) { return databaseError(error); }
}
