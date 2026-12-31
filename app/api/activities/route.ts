import { NextResponse } from "next/server";
import {featureDb} from "@/lib/workspaceDb";
import { getSession } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const session = await getSession({ sample: true });

  if (!session.memberId || !session.teamId) return NextResponse.json({ error: "Sign in first." }, { status: 401 });
  const rows=await featureDb().feed(session);
  return NextResponse.json({ activities: rows });
}
