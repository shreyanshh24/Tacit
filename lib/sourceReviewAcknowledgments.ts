import { createHash, randomUUID } from "node:crypto";
import type { Database } from "better-sqlite3";
import { type HistoryFlag } from "./sourceAudit";

export type ReviewRecord = "decision" | "answer";

export interface SourceReviewState {
  version: string;
  reviewedAt: string | null;
  reviewedBy: string | null;
  undoToken?: string;
}

export function sourceReviewVersion(flags: readonly HistoryFlag[]): string | null {
  if (!flags.length) return null;
  const entries = flags.map(({ status, sourceId, documentIds }) =>
    JSON.stringify([status, sourceId, [...documentIds].sort((a, b) => a - b)])
  );
  return createHash("sha256").update(JSON.stringify([...new Set(entries)].sort())).digest("hex");
}

export function createSourceReviewStateReader(
  db: Database, projectId: number, type: ReviewRecord, memberId?: number
) {
  const lookup = db.prepare(`
    SELECT r.reviewed_at AS reviewedAt, m.name AS reviewedBy, r.reviewer_id AS reviewerId,
           COALESCE(r.review_token, r.reviewed_at) AS undoToken
    FROM source_review_acknowledgments r
    LEFT JOIN members m ON m.id = r.reviewer_id
    WHERE r.project_id = ? AND r.record_type = ? AND r.record_id = ? AND r.version = ?
  `);
  return (id: number, flags: readonly HistoryFlag[]): SourceReviewState | null => {
    const version = sourceReviewVersion(flags);
    if (version === null) return null;
    const row = lookup.get(projectId, type, id, version) as {
      reviewedAt: string; reviewedBy: string | null; reviewerId: number; undoToken: string;
    } | undefined;
    return {
      version,
      reviewedAt: row?.reviewedAt ?? null,
      reviewedBy: row?.reviewedBy ?? null,
      ...(row && row.reviewerId === memberId ? { undoToken: row.undoToken } : {}),
    };
  };
}

export function saveSourceReview(
  db: Database, projectId: number, type: ReviewRecord, id: number, version: string, memberId: number
) {
  db.prepare(`
    INSERT INTO source_review_acknowledgments
      (project_id, record_type, record_id, version, reviewer_id, reviewed_at, review_token)
    VALUES (?, ?, ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), ?)
    ON CONFLICT(project_id, record_type, record_id) DO UPDATE SET
      version = excluded.version, reviewer_id = excluded.reviewer_id, reviewed_at = excluded.reviewed_at,
      review_token = excluded.review_token
    WHERE source_review_acknowledgments.version <> excluded.version
  `).run(projectId, type, id, version, memberId, randomUUID());
}

export function undoSourceReview(
  db: Database, projectId: number, type: ReviewRecord, id: number, memberId: number, undoToken: string
): "undone" | "missing" | "forbidden" | "stale" {
  return db.transaction(() => {
    const row = db.prepare(`
      SELECT reviewer_id AS reviewerId, COALESCE(review_token, reviewed_at) AS undoToken
      FROM source_review_acknowledgments
      WHERE project_id = ? AND record_type = ? AND record_id = ?
    `).get(projectId, type, id) as { reviewerId: number; undoToken: string } | undefined;
    if (!row) return "missing";
    if (row.reviewerId !== memberId) return "forbidden";
    if (row.undoToken !== undoToken) return "stale";

    db.prepare(`
      DELETE FROM source_review_acknowledgments
      WHERE project_id = ? AND record_type = ? AND record_id = ?
    `).run(projectId, type, id);
    return "undone";
  }).immediate();
}
