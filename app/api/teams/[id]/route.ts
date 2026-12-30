import { NextResponse } from "next/server";
import {featureDb} from "@/lib/workspaceDb";
import { getSession, clearSession } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function DELETE(
  _req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const teamId = Number(id);
  const session = await getSession();

  const blocked=await featureDb().remove("team",teamId,session.teamId,session.memberId);
  if(blocked) return NextResponse.json({error:blocked.error},{status:blocked.status});

  if (session.teamId === teamId) await clearSession();
  return NextResponse.json({ ok: true });
}
