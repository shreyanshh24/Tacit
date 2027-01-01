import { NextResponse } from "next/server";
import {accessDb, featureDb, teamDb} from "@/lib/workspaceDb";
import { getSession, writeSession } from "@/lib/session";
import { accepted } from "@/lib/access";
import { hosted } from "@/lib/hosted";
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
    if (hosted()) {
      // Everyone looks at the same read-only sample, so opening it costs nothing.
      const gate = await accessDb().gate(home.memberId, null);
      if (!gate || !accepted(gate.email, gate.status)) return NextResponse.json({ error: "Ask for access first." }, { status: 403 });
      const sample = await accessDb().enterSample(home.memberId);
      if (!sample) return NextResponse.json({ error: "The sample is not ready yet." }, { status: 404 });
      await writeSession({ teamId: home.teamId, memberId: home.memberId, projectId: sample });
      return NextResponse.json({ ok: true });
    }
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
