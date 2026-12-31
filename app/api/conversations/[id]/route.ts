import { NextResponse } from "next/server";
import {featureDb} from "@/lib/workspaceDb";
import { chatHistory,databaseError } from "@/lib/workspaceDb";
import { getSession } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Fetch a conversation's messages (oldest first), with live status for resume. */
export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const session = await getSession({ sample: true });
  if (session.projectId === null) {
    return NextResponse.json({ error: "Conversation not found." }, { status: 404 });
  }
  let conv;
  try {
    conv = Number.isSafeInteger(Number(id)) ? await chatHistory(session,Number(id)) : null;
  } catch(error) { return databaseError(error); }
  if (!conv) return NextResponse.json({ error: "Conversation not found." }, { status: 404 });
  const rows=conv.messages;
  // Source review and citation enrichment still use the live document store.
  const features=featureDb();

  const messages = await Promise.all(rows.map(async (r) => {
    const {sources,cards,sourceReview,sourceReviewState}=r.role==="assistant"
      ? await features.answer(session.projectId!,r.id,r.meta??null,r.sources)
      : {sources:null,cards:null,sourceReview:[],sourceReviewState:null};
    return {
      id: r.id,
      role: r.role,
      mode: r.mode,
      content: r.content ?? "",
      status: r.status ?? "done",
      sources,
      cards,
      sourceReview,
      sourceReviewState: r.status === "streaming" ? null : sourceReviewState,
    };
  }));

  return NextResponse.json({
    id: Number(id),
    title: conv.title,
    messages,
  }, { headers: { "Cache-Control": "no-store" } });
}
