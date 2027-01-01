import { NextResponse, after } from "next/server";
import { hosted } from "@/lib/hosted";
import { getSession, inSample } from "@/lib/session";
import { friendlyError } from "@/lib/llm";
import { startChatTurn } from "@/lib/chatRunner";
import { askingAs } from "@/lib/aiUsage";
import { liveDb } from "@/lib/workspaceDb";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * Start a chat turn. Returns immediately with the conversation + assistant
 * message ids; the answer generates in the background and is persisted
 * incrementally. The client renders it by polling the conversation.
 */
export async function POST(req: Request) {
  try {
    const body = await req.json();
    const message: string = (body?.message ?? "").toString();
    if (!message.trim()) {
      return NextResponse.json({ error: "Empty message" }, { status: 400 });
    }
    const session = await getSession({ sample: true });
    if (session.projectId === null) {
      return NextResponse.json({ error: "No active project." }, { status: 400 });
    }
    const conversationId = body?.conversationId ?? null;
    if (conversationId !== null && (!Number.isSafeInteger(conversationId) ||
        !(await liveDb().owns(session,conversationId)))) {
      return NextResponse.json({ error: "Conversation not found." }, { status: 404 });
    }
    const readOnly = await inSample(session);
    const { done, ...started } = await askingAs(session, () => startChatTurn({
      conversationId,
      message,
      forcedMode: body?.mode,
      title: body?.title,
      jiraKey: body?.jiraKey ?? null,
      session,
      readOnly,
    }));
    // A hosted server may stop after responding, so ask it to wait for the answer.
    if (hosted()) after(() => done);
    return NextResponse.json(started);
  } catch (e) {
    console.error(e);
    return NextResponse.json({ error: friendlyError(e) }, { status: 500 });
  }
}
