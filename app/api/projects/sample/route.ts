import { NextResponse } from "next/server";
import {featureDb, teamDb} from "@/lib/workspaceDb";
import { mayCreateProjects } from "@/lib/hosted";
import { getSession, writeSession } from "@/lib/session";
import { loadSampleIntoProject } from "@/lib/ingest";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

const SAMPLE_NAME = "Sample: NimbusPay";

export async function POST() {
  try {
    const session = await getSession();
    if (!session.teamId || !session.memberId) {
      return NextResponse.json(
        { error: "Sign in to a team as a member first." },
        { status: 401 }
      );
    }

    const home = await teamDb().home(session.memberId);
    if (!home) throw new Error("Invalid membership");
    if (!mayCreateProjects(home.email))
      return NextResponse.json({ error: "Ask the owner of a project for its code, then join it." }, { status: 403 });
    const project=await featureDb().sample(home.teamId,home.memberId,SAMPLE_NAME);
    const result = await loadSampleIntoProject(project.id);

    // Switch the session to the freshly loaded sample project.
    await writeSession({
      teamId: home.teamId,
      memberId: home.memberId,
      projectId: project.id,
    });

    return NextResponse.json({ ok: true, project, ...result });
  } catch (e) {
    console.error(e);
    return NextResponse.json({ error: String((e as Error).message ?? e) }, { status: 500 });
  }
}
