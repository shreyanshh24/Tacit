import { NextResponse } from "next/server";
import {featureDb} from "@/lib/workspaceDb";
import { getSession, writeSession } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function DELETE(
  _req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const projectId = Number(id);
  const session = await getSession();

  const blocked=await featureDb().remove("project",projectId,session.teamId,session.memberId);
  if(blocked) return NextResponse.json({error:blocked.error},{status:blocked.status});

  if (session.projectId === projectId) {
    await writeSession({ teamId: session.teamId, memberId: session.memberId, projectId: null });
  }
  return NextResponse.json({ ok: true });
}
