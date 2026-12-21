import type { Database } from "better-sqlite3";
import { createProjectSourceReview } from "./sourceAudit";
import { createSourceReviewStateReader, type ReviewRecord } from "./sourceReviewAcknowledgments";

export interface NeedsReviewItem {
  id: number;
  type: ReviewRecord;
  title: string;
  href: string;
  flagCount: number;
}

export interface ReviewedItem extends NeedsReviewItem {
  reviewedAt: string;
  reviewedBy: string | null;
  undoToken?: string;
}

export interface ProjectReviewLists {
  items: NeedsReviewItem[];
  reviewedItems: ReviewedItem[];
}

type ReviewCandidate = {
  id: number;
  type: ReviewRecord;
  title: string | null;
  conversationId: number | null;
  meta: string | null;
  sources: string | null;
  sourceDocumentId: number | null;
};

export function listProjectReviews(db: Database, projectId: number, memberId?: number): ProjectReviewLists {
  return db.transaction(() => {
    const rows = db.prepare(`
      SELECT id, 'decision' AS type, title, NULL AS conversationId, NULL AS meta,
             source_ids AS sources, source_document_id AS sourceDocumentId, datetime(ts) AS savedAt
      FROM decisions
      WHERE project_id = @projectId AND source_ids IS NOT NULL
      UNION ALL
      SELECT m.id, 'answer' AS type, c.title, c.id AS conversationId, m.meta,
             m.sources, NULL AS sourceDocumentId, datetime(m.created_at) AS savedAt
      FROM chat_messages m JOIN chat_conversations c ON c.id = m.conversation_id
      WHERE c.project_id = @projectId AND m.role = 'assistant' AND m.status IS NOT 'streaming'
        AND (m.meta IS NOT NULL OR m.sources IS NOT NULL)
      ORDER BY savedAt DESC, type, id DESC
    `).all({ projectId }) as ReviewCandidate[];

    const review = createProjectSourceReview(db, projectId);
    const readState = {
      decision: createSourceReviewStateReader(db, projectId, "decision", memberId),
      answer: createSourceReviewStateReader(db, projectId, "answer", memberId),
    };

    const items: NeedsReviewItem[] = [];
    const reviewedItems: ReviewedItem[] = [];
    for (const { id, type, title, conversationId, meta, sources, sourceDocumentId } of rows) {
      const flags = type === "decision" ? review.savedDecision(sources, sourceDocumentId) : review.answer(meta, sources);
      const state = readState[type](id, flags);
      if (!state) continue;
      const item: NeedsReviewItem = {
        id,
        type,
        title: title?.trim() || (type === "decision" ? "Untitled decision" : "Untitled conversation"),
        href: type === "decision" ? `/decisions?decision=${id}` : `/?conversation=${conversationId}&answer=${id}`,
        flagCount: flags.length,
      };
      if (state.reviewedAt) {
        reviewedItems.push({
          ...item, reviewedAt: state.reviewedAt, reviewedBy: state.reviewedBy, undoToken: state.undoToken,
        });
      } else {
        items.push(item);
      }
    }
    reviewedItems.sort((a, b) => b.reviewedAt.localeCompare(a.reviewedAt));
    return { items, reviewedItems };
  })();
}
