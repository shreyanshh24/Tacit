import type { Database } from "better-sqlite3";

import { createProjectSourceReview } from "./sourceAudit";

// Both retrieval paths bind d to the decision and @projectId to the session.
export const eligibleTip = `
  d.project_id = @projectId AND NULLIF(trim(d.decision), '') IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM decision_versions newer
    WHERE newer.previous_id=d.id AND newer.project_id=d.project_id)
  AND (d.source_document_id IS NULL OR EXISTS (SELECT 1 FROM documents doc
    WHERE doc.id=d.source_document_id AND doc.project_id=d.project_id AND doc.quarantined_at IS NULL))
`;

export interface SupersededSource {
  documentId: number;
  supersededDecisionId: number;
  currentDecisionId: number | null;
  currentDocumentId: number | null;
  direct: number;
  previousTitle: string | null;
  currentTitle: string | null;
  currentDecision: string | null;
  /** Why the retrieved source's decision was superseded (reason on the first edge). */
  changeReason: string | null;
}

export const successorSql=`
    WITH RECURSIVE
    start(doc_id, decision_id, reason) AS (
      SELECT d.source_document_id, d.id,
             (SELECT v.reason FROM decision_versions v
              WHERE v.previous_id = d.id AND v.project_id = @projectId)
      FROM decisions d
      WHERE d.project_id = @projectId
        AND d.source_document_id IN (SELECT value FROM json_each(@docIds))
        AND EXISTS (
          SELECT 1 FROM decision_versions v
          WHERE v.previous_id = d.id AND v.project_id = @projectId
        )
    ),
    chain(doc_id, start_id, cur_id, reason) AS (
      SELECT doc_id, decision_id, decision_id, reason FROM start
      UNION
      SELECT c.doc_id, c.start_id, v.decision_id, c.reason
      FROM chain c
      JOIN decision_versions v
        ON v.previous_id = c.cur_id AND v.project_id = @projectId
    )
    SELECT c.doc_id        AS "documentId",
           c.start_id      AS "supersededDecisionId",
           original.title  AS "previousTitle",
           d.id            AS "currentDecisionId",
           d.source_document_id AS "currentDocumentId",
           EXISTS (SELECT 1 FROM decision_versions edge WHERE edge.project_id=@projectId
             AND edge.previous_id=c.start_id AND edge.decision_id=d.id) AS direct,
           d.source_ids, d.source_document_id,
           d.title         AS "currentTitle",
           d.decision      AS "currentDecision",
           c.reason        AS "changeReason"
    FROM chain c
    JOIN decisions original ON original.id=c.start_id AND original.project_id=@projectId
    LEFT JOIN decisions d ON d.id = c.cur_id AND ${eligibleTip}
    WHERE NOT EXISTS (
      SELECT 1 FROM decision_versions v
      WHERE v.previous_id = c.cur_id AND v.project_id = @projectId
    ) ORDER BY c.doc_id, c.start_id
  `;

/**
 * For a set of retrieved document ids, find those that are the recorded source
 * (`decisions.source_document_id`) of a decision that has since been superseded,
 * and resolve each to the current tip of its version chain.
 *
 * Keep every replacement, even when multiple rules came from one document.
 * Cycles are impossible: supersedeDecision rejects them at write time, so the
 * recursive walk always terminates at a unique tip.
 */
export function supersededSourceMap(
  db: Database,
  projectId: number,
  documentIds: readonly number[],
): Map<number, SupersededSource[]> {
  const map = new Map<number, SupersededSource[]>();
  if (!documentIds.length) return map;

  const rows = db.prepare(successorSql)
    .all({ projectId, docIds: JSON.stringify([...documentIds]) }) as (SupersededSource & {
      source_ids: string | null; source_document_id: number | null;
    })[];

  const review = createProjectSourceReview(db, projectId);
  for (const { source_ids, source_document_id, ...row } of rows) {
    const entries = map.get(row.documentId) ?? [];
    if (!row.currentDecisionId || review.savedDecision(source_ids, source_document_id).length) {
      // Don't expose the blocked successor or silently restore the old rule.
      entries.push({ ...row, currentDocumentId: null, currentDecisionId: null, currentTitle: null, currentDecision: null, changeReason: null });
    } else {
      entries.push(row);
    }
    map.set(row.documentId, entries);
  }
  return map;
}
