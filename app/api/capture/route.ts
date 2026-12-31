import { NextResponse } from "next/server";
import { saveCapture } from "@/lib/handlers";
import { getSession } from "@/lib/session";
import { memoryDb,databaseError } from "@/lib/workspaceDb";
import { VerificationError } from "@/lib/database";
import { requireProjectId } from "@/lib/projectScope";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

/** List captured context documents for the current project (newest first). */
export async function GET() {
  try {
    const session = await getSession();
    if (!session.projectId) return NextResponse.json({ error: "Select a project." }, { status: 401 });
    const captures=await memoryDb().captures(requireProjectId(session.projectId));
    return NextResponse.json({ captures });
  } catch (e) {
    if(e instanceof VerificationError) return databaseError(e);
    console.error(e);
    return NextResponse.json(
      { captures: [], error: String((e as Error).message ?? e) },
      { status: 200 }
    );
  }
}

/** Create a captured context document, embed it, and optionally link a ticket. */
export async function POST(req: Request) {
  try {
    const { title, content, jiraKey } = await req.json();
    if (!content || typeof content !== "string" || !content.trim()) {
      return NextResponse.json({ error: "Content is required" }, { status: 400 });
    }

    const session = await getSession();
    if (!session.projectId) return NextResponse.json({ error: "Select a project." }, { status: 401 });
    const {sourceId,cleanTitle,key,jiraUrl}=await saveCapture(content,session,title,jiraKey);
    return NextResponse.json({
      success: true,
      source_id: sourceId,
      title: cleanTitle,
      linked_jira_key: key,
      linked_jira_url: jiraUrl,
    });
  } catch (e) {
    if(e instanceof VerificationError) return databaseError(e);
    console.error(e);
    return NextResponse.json({ error: String((e as Error).message ?? e) }, { status: 500 });
  }
}
