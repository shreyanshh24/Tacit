import { NextResponse } from "next/server";
import { getDb, TeamRow, MemberRow, ProjectRow } from "@/lib/db";
import { demoMode, getSession, writeSession, clearSession, resolveSession, Session } from "@/lib/session";
import { PROJECT_SUMMARY_COLUMNS } from "@/lib/projectSummary";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function hydrate(session: Session) {
  const db = getDb();
  const team = session.teamId
    ? (db.prepare("SELECT * FROM teams WHERE id = ?").get(session.teamId) as TeamRow | undefined)
    : undefined;
  const member = session.memberId
    ? (db.prepare("SELECT * FROM members WHERE id = ?").get(session.memberId) as MemberRow | undefined)
    : undefined;
  const project = session.projectId
    ? (db.prepare(`SELECT ${PROJECT_SUMMARY_COLUMNS} FROM projects WHERE id = ?`).get(session.projectId) as ProjectRow | undefined)
    : undefined;
  return {
    session,
    demo: demoMode(),
    team: team ?? null,
    member: member ?? null,
    project: project ?? null,
  };
}

export async function GET() {
  const session = await getSession();
  return NextResponse.json(hydrate(session));
}

export async function POST(req: Request) {
  const current = await getSession();
  if (!demoMode() && !current.memberId) return NextResponse.json({ error: "Sign in first." }, { status: 401 });
  const body = (await req.json()) as Partial<Session>;
  if (!demoMode() && ((body.memberId !== undefined && body.memberId !== current.memberId) ||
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
  const resolved = resolveSession(next);
  if (resolved.teamId !== next.teamId || resolved.memberId !== next.memberId ||
      resolved.projectId !== next.projectId) {
    return NextResponse.json({ error: "Invalid team, member, or project selection." }, { status: 403 });
  }
  await writeSession(next);
  return NextResponse.json(hydrate(next));
}

export async function DELETE() {
  await clearSession();
  return NextResponse.json({ ok: true });
}
