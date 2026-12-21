import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { getSession } from "@/lib/session";
import { createProjectSourceReview } from "@/lib/sourceAudit";
import { listProjectReviews } from "@/lib/needsReview";
import {
  createSourceReviewStateReader, saveSourceReview, sourceReviewVersion, undoSourceReview,
} from "@/lib/sourceReviewAcknowledgments";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const { projectId, memberId } = await getSession();
  const lists = projectId === null
    ? { items: [], reviewedItems: [] }
    : listProjectReviews(getDb(), projectId, memberId ?? undefined);
  return NextResponse.json({ projectId, ...lists }, { headers: { "Cache-Control": "no-store" } });
}

export async function POST(req: Request) {
  const session = await getSession();
  const { projectId, memberId } = session;
  if (projectId === null || memberId === null) {
    return NextResponse.json({ error: "Select a project before marking a review." }, { status: 400 });
  }

  const body = await req.json().catch(() => null);
  const { type, id, version } = body ?? {};
  if ((type !== "decision" && type !== "answer") || !Number.isSafeInteger(id) || id <= 0 ||
      typeof version !== "string" || !/^[a-f0-9]{64}$/.test(version)) {
    return NextResponse.json({ error: "Invalid review request." }, { status: 400 });
  }

  const db = getDb();
  const result = db.transaction(() => {
    const review = createProjectSourceReview(db, projectId);
    let flags;
    if (type === "decision") {
      const row = db.prepare("SELECT source_ids, source_document_id FROM decisions WHERE id = ? AND project_id = ?")
        .get(id, projectId) as { source_ids: string | null; source_document_id: number | null } | undefined;
      if (!row) return { status: 404, error: "Saved record not found." } as const;
      flags = review.savedDecision(row.source_ids, row.source_document_id);
    } else {
      const row = db.prepare(`
        SELECT m.meta, m.sources, m.status FROM chat_messages m
        JOIN chat_conversations c ON c.id = m.conversation_id
        WHERE m.id = ? AND m.role = 'assistant' AND c.project_id = ?
      `).get(id, projectId) as { meta: string | null; sources: string | null; status: string | null } | undefined;
      if (!row) return { status: 404, error: "Saved record not found." } as const;
      if (row.status === "streaming") return { status: 409, error: "Wait for the answer to finish." } as const;
      flags = review.answer(row.meta, row.sources);
    }
    if (sourceReviewVersion(flags) !== version) {
      return { status: 409, error: "The source flags have changed. Reload the record before reviewing it." } as const;
    }
    saveSourceReview(db, projectId, type, id, version, memberId);
    const readState = createSourceReviewStateReader(db, projectId, type);
    return { status: 200, sourceReviewState: readState(id, flags) } as const;
  }).immediate();

  if (result.status !== 200) return NextResponse.json({ error: result.error }, { status: result.status });
  return NextResponse.json({ sourceReviewState: result.sourceReviewState });
}

export async function DELETE(req: Request) {
  const { projectId, memberId } = await getSession();
  if (projectId === null || memberId === null) {
    return NextResponse.json({ error: "Select a project before undoing a review." }, { status: 400 });
  }
  const { type, id, undoToken } = (await req.json().catch(() => null)) ?? {};
  if ((type !== "decision" && type !== "answer") || !Number.isSafeInteger(id) || id <= 0 ||
      typeof undoToken !== "string" || !undoToken.length || undoToken.length > 64) {
    return NextResponse.json({ error: "Invalid undo request." }, { status: 400 });
  }

  const db = getDb();
  const result = undoSourceReview(db, projectId, type, id, memberId, undoToken);
  if (result === "missing") {
    return NextResponse.json({ error: "Review not found. Reopen Needs Review to refresh the list." }, { status: 404 });
  }
  if (result === "forbidden") {
    return NextResponse.json({ error: "Only the person who marked this item reviewed can undo it." }, { status: 403 });
  }
  if (result === "stale") {
    return NextResponse.json({ error: "This review has changed. Reopen Needs Review before undoing it." }, { status: 409 });
  }
  return NextResponse.json(
    { projectId, ...listProjectReviews(db, projectId, memberId) },
    { headers: { "Cache-Control": "no-store" } },
  );
}
