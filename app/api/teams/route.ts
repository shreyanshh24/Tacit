import { demoMode } from "@/lib/session";
import { NextResponse } from "next/server";
import {featureDb} from "@/lib/workspaceDb";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  if (!(await demoMode())) return NextResponse.json({ error: "Demo only." }, { status: 403 });
  const teams=await featureDb().teams();
  return NextResponse.json({ teams });
}

export async function POST(req: Request) {
  if (!(await demoMode())) return NextResponse.json({ error: "Demo only." }, { status: 403 });
  const { name } = await req.json();
  if (!name || typeof name !== "string" || !name.trim()) {
    return NextResponse.json({ error: "Team name is required" }, { status: 400 });
  }
  const team=await featureDb().createTeam(name.trim());
  return NextResponse.json({ team });
}
