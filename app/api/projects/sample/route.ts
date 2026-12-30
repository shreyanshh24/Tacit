import { NextResponse } from "next/server";
import {featureDb} from "@/lib/workspaceDb";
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

    const project=await featureDb().sample(session.teamId,session.memberId,SAMPLE_NAME);
    const result = await loadSampleIntoProject(project.id);

    // Switch the session to the freshly loaded sample project.
    await writeSession({
      teamId: session.teamId,
      memberId: session.memberId,
      projectId: project.id,
    });

    return NextResponse.json({ ok: true, project, ...result });
  } catch (e) {
    console.error(e);
    return NextResponse.json({ error: String((e as Error).message ?? e) }, { status: 500 });
  }
}
