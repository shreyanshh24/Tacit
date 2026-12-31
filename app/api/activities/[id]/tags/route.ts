import { canAccessActivity } from "@/lib/activityAccess";
import { NextResponse } from "next/server";
import {featureDb} from "@/lib/workspaceDb";
import { getSession } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const session=await getSession();
  if (!session.teamId || !await canAccessActivity(Number(id),session)) return NextResponse.json({ error: "Activity not found." }, { status: 404 });
  const tags=await featureDb().tags(session.teamId,Number(id),"read");
  return NextResponse.json({ tags });
}

export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const session=await getSession();
  if (!session.teamId || !await canAccessActivity(Number(id),session)) return NextResponse.json({ error: "Activity not found." }, { status: 404 });
  const activityId = Number(id);
  if (!session.memberId) {
    return NextResponse.json({ error: "Sign in to tag members." }, { status: 401 });
  }
  const { memberId } = await req.json();
  const tags=await featureDb().tags(session.teamId,activityId,"add",Number(memberId));
  if(!tags) return NextResponse.json({error:"Unknown team member."},{status:400});
  return NextResponse.json({ tags });
}

export async function DELETE(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const session=await getSession();
  if (!session.teamId || !await canAccessActivity(Number(id),session)) return NextResponse.json({ error: "Activity not found." }, { status: 404 });
  const activityId = Number(id);
  const { memberId } = await req.json();
  const tags=await featureDb().tags(session.teamId,activityId,"delete",Number(memberId));
  return NextResponse.json({ tags });
}
