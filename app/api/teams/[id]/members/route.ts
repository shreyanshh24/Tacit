import { demoMode } from "@/lib/session";
import { getSession } from "@/lib/session";
import { NextResponse } from "next/server";
import {featureDb} from "@/lib/workspaceDb";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  if (!(await demoMode()) && (await getSession()).teamId !== Number(id)) {
    return NextResponse.json({ error: "Forbidden." }, { status: 403 });
  }
  const members=await featureDb().members(Number(id));
  return NextResponse.json({ members });
}

export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  if (!(await demoMode())) return NextResponse.json({ error: "Demo only." }, { status: 403 });
  const teamId = Number(id);
  const { name, email, role } = await req.json();
  if (!name || typeof name !== "string" || !name.trim()) {
    return NextResponse.json({ error: "Member name is required" }, { status: 400 });
  }
  const member=await featureDb().addMember(teamId,name.trim(),email?.trim()||null,role?.trim()||"Member");
  if(!member) return NextResponse.json({error:"Team not found"},{status:404});
  return NextResponse.json({ member });
}
