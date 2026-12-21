import { NextResponse } from "next/server";
import { getDb, ChatMessageRow, ChatConversationRow } from "@/lib/db";
import { getSession } from "@/lib/session";
import { createProjectSourceReview } from "@/lib/sourceAudit";
import { createSourceReviewStateReader } from "@/lib/sourceReviewAcknowledgments";
import { createChatSourceReader } from "@/lib/chatSources";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Fetch a conversation's messages (oldest first), with live status for resume. */
export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const session = await getSession();
  if (session.projectId === null) {
    return NextResponse.json({ error: "Conversation not found." }, { status: 404 });
  }
  const db = getDb();
  const conv = db
    .prepare("SELECT * FROM chat_conversations WHERE id = ? AND project_id = ?")
    .get(Number(id), session.projectId) as ChatConversationRow | undefined;
  if (!conv) return NextResponse.json({ error: "Conversation not found." }, { status: 404 });

  const rows = db
    .prepare(
      "SELECT * FROM chat_messages WHERE conversation_id = ? ORDER BY id ASC"
    )
    .all(Number(id)) as ChatMessageRow[];

  const review = createProjectSourceReview(db, session.projectId);
  const readReviewState = createSourceReviewStateReader(db, session.projectId, "answer");
  const readChatSources = createChatSourceReader(db, session.projectId);
  const messages = rows.map((r) => {
    const { sources, cards } = r.role === "assistant"
      ? readChatSources(r.meta, r.sources) : { sources: null, cards: null };
    const sourceReview = r.role === "assistant" ? review.answer(r.meta ?? null, r.sources) : [];
    return {
      id: r.id,
      role: r.role,
      mode: r.mode,
      content: r.content ?? "",
      status: r.status ?? "done",
      sources,
      cards,
      sourceReview,
      sourceReviewState: r.status === "streaming" ? null : readReviewState(r.id, sourceReview),
    };
  });

  return NextResponse.json({
    id: Number(id),
    title: conv.title,
    messages,
  }, { headers: { "Cache-Control": "no-store" } });
}
