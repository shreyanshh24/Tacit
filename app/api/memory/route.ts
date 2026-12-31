import { VerificationError } from "@/lib/database";
import { databaseError } from "@/lib/workspaceDb";
import { NextResponse } from "next/server";
import { runMemory } from "@/lib/handlers";
import { buildStreamingResponse } from "@/lib/stream";
import { friendlyError } from "@/lib/llm";
import { getSession } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

export async function POST(req: Request) {
  try {
    const { question } = await req.json();
    if (!question || typeof question !== "string") {
      return NextResponse.json({ error: "Missing question" }, { status: 400 });
    }

    const session = await getSession();
    if (session.projectId === null) {
      return NextResponse.json({ error: "No active project." }, { status: 400 });
    }
    const result = await runMemory(question, session);
    return buildStreamingResponse(result.prompt!, result.sources, result.system,
      result.citationPairs, result.sources?.map(s => s.source_id ?? String(s.document_id)));
  } catch (e) {
    if(e instanceof VerificationError) return databaseError(e);
    console.error(e);
    return NextResponse.json({ error: friendlyError(e) }, { status: 500 });
  }
}
