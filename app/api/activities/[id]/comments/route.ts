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
  const comments=await featureDb().comments(session.teamId,Number(id));
  return NextResponse.json({ comments });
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
    return NextResponse.json(
      { error: "You must be signed in as a member to comment." },
      { status: 401 }
    );
  }
  const { body } = await req.json();
  if (!body || typeof body !== "string" || !body.trim()) {
    return NextResponse.json({ error: "Comment cannot be empty" }, { status: 400 });
  }
  const comment=await featureDb().comment(session.teamId,activityId,session.memberId,body.trim());
  if(!comment) return NextResponse.json({error:"Activity not found"},{status:404});
  return NextResponse.json({ comment });
}
