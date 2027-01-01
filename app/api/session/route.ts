import { NextResponse } from "next/server";
import { accessDb, liveDb } from "@/lib/workspaceDb";
import { accepted, isAdmin } from "@/lib/access";
import { hosted } from "@/lib/hosted";
import { demoMode, getSession, writeSession, clearSession, resolveSession, Session } from "@/lib/session";


export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function hydrate(session: Session) {
  const gate = hosted() && session.memberId ? await accessDb().gate(session.memberId,session.projectId) : undefined;
  const admin = isAdmin(gate?.email);
  // A local installation belongs to the person running it, so nothing is asked there.
  const access = !hosted() || (gate && accepted(gate.email,gate.status)) ? "accepted" : gate?.status ?? "none";
  return {...await liveDb().hydrate(session),demo:await demoMode(),hosted:hosted(),access,admin,
    waiting:admin ? await accessDb().waiting() : 0,sample:!!gate?.sample && !!session.projectId};
}

export async function GET() {
  const session = await getSession({ sample: true });
  return NextResponse.json(await hydrate(session));
}

export async function POST(req: Request) {
  const current = await getSession({ sample: true });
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
    const opened = await getSession({ sample: true });
    if (projectId && opened.projectId !== projectId)
      return NextResponse.json({ error: "This project is closed, because its owner no longer has access to Tacit." }, { status: 403 });
    return NextResponse.json(await hydrate(opened));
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
