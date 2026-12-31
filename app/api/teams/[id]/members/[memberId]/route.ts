import { demoMode } from "@/lib/session";
import { NextResponse } from "next/server";
import {featureDb} from "@/lib/workspaceDb";
import { getSession, writeSession } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function DELETE(
  _req: Request,
  { params }: { params: Promise<{ id: string; memberId: string }> }
) {
  if (!(await demoMode())) return NextResponse.json({ error: "Demo only." }, { status: 403 });
  const { id,memberId } = await params;
  const targetId = Number(memberId);
  const session = await getSession();

  const teamId=Number(id);
  const denied=()=>NextResponse.json({error:"Only members of this team can manage membership."},{status:403});
  if(!session.memberId || session.teamId!==teamId) return denied();
  const isSelf=session.memberId===targetId;
  const blocked=await featureDb().remove("member",targetId,session.teamId,session.memberId);
  if(blocked) return NextResponse.json({error:blocked.error},{status:blocked.status});

  // If you removed yourself, drop back to the member picker.
  if (isSelf) {
    await writeSession({ teamId: session.teamId, memberId: null, projectId: session.projectId });
  }
  return NextResponse.json({ ok: true });
}
