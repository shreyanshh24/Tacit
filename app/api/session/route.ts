import { NextResponse } from "next/server";
import { liveDb, teamDb } from "@/lib/workspaceDb";
import { hosted, mayCreateProjects } from "@/lib/hosted";
import { demoMode, getSession, writeSession, clearSession, resolveSession, Session } from "@/lib/session";


export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function hydrate(session: Session) {
  const online = hosted();
  const home = online && session.memberId ? await teamDb().home(session.memberId) : undefined;
  return {...await liveDb().hydrate(session),demo:await demoMode(),hosted:online,mayCreate:mayCreateProjects(home?.email)};
}

export async function GET() {
  const session = await getSession();
  return NextResponse.json(await hydrate(session));
}

export async function POST(req: Request) {
  const current = await getSession();
  const demo = await demoMode();
  if (!demo && !current.memberId) return NextResponse.json({ error: "Sign in first." }, { status: 401 });
  const body = (await req.json()) as Partial<Session>;
  if (!demo && ((body.memberId !== undefined && body.memberId !== current.memberId) ||
      (body.teamId !== undefined && body.teamId !== current.teamId))) {
    return NextResponse.json({ error: "Cannot switch account." }, { status: 403 });
  }
  if (!demo) {
    const projectId = body.projectId === undefined ? current.projectId : body.projectId;
    if (projectId !== null && !Number.isSafeInteger(projectId)) return NextResponse.json({ error: "Invalid project." }, { status: 400 });
    try { await writeSession({ ...current, projectId }); }
    catch { return NextResponse.json({ error: "You do not have access to that project." }, { status: 403 }); }
    return NextResponse.json(await hydrate(await getSession()));
  }
  const teamId = body.teamId === undefined ? current.teamId : body.teamId;
  const memberId = body.memberId === undefined
    ? (teamId === current.teamId ? current.memberId : null)
    : body.memberId;
  const sameMember = teamId === current.teamId && memberId === current.memberId;
  const next: Session = {
    teamId,
    memberId,
    projectId: body.projectId === undefined ? (sameMember ? current.projectId : null) : body.projectId,
  };
  const resolved = await resolveSession(next);
  if (resolved.teamId !== next.teamId || resolved.memberId !== next.memberId ||
      resolved.projectId !== next.projectId) {
    return NextResponse.json({ error: "Invalid team, member, or project selection." }, { status: 403 });
  }
  await writeSession(next);
  return NextResponse.json(await hydrate(next));
}

export async function DELETE() {
  await clearSession();
  return NextResponse.json({ ok: true });
}
