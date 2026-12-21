import { NextResponse } from "next/server";
import { getSession } from "@/lib/session";
import { syncSources } from "@/lib/sources";
import { getDb } from "@/lib/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

/** Import the active project's configured documents into its memory. */
export async function POST() {
  try {
    const session = await getSession();
    if (session.projectId === null) {
      return NextResponse.json({ error: "Select a project before syncing sources." }, { status: 400 });
    }
    const ownsProject = getDb().prepare(
      "SELECT 1 FROM projects WHERE id = ? AND team_id = ? AND owner_member_id = ?"
    ).get(session.projectId, session.teamId, session.memberId);
    if (!ownsProject) {
      return NextResponse.json({ error: "Only the project owner can sync sources." }, { status: 403 });
    }
    return NextResponse.json({ ok: true, ...await syncSources(session.projectId) });
  } catch (e) {
    console.error("Project source sync failed", e);
    return NextResponse.json(
      { error: "Source sync failed. Check the project's source configuration and server logs." },
      { status: 500 }
    );
  }
}
