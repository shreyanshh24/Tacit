import { NextResponse } from "next/server";
import { liveDb } from "@/lib/workspaceDb";
import { demoMode, getSession, writeSession, clearSession, resolveSession, Session } from "@/lib/session";


export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function hydrate(session: Session) {
  return {...await liveDb().hydrate(session),demo:await demoMode()};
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
