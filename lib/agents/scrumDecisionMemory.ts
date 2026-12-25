import type { Database } from "better-sqlite3";
import { createProjectSourceReview } from "../sourceAudit";

const issueKeyPattern = "[A-Z][A-Z0-9_]*-[1-9][0-9]*";
const exactIssueKey = new RegExp(`^${issueKeyPattern}$`);

export function normalizeScrumTicket(value: string): string | null {
  const key = value.trim().toUpperCase();
  return exactIssueKey.test(key) ? key : null;
}

export function extractScrumTickets(text: string): string[] {
  const keys = text.toUpperCase().match(new RegExp(`\\b${issueKeyPattern}\\b`, "g")) ?? [];
  return [...new Set(keys)];
}

interface SavedDecision {
  id: number;
  title: string | null;
  decision: string;
  outcome: string | null;
  ts: string | null;
  source_ids: string;
  source_document_id: number | null;
  ticket_keys: string;
}

/** Read the newest eligible decisions for authorized project ID and normalized Jira keys. */
export function findScrumDecisionMemory(db: Database, projectId: number, tickets: readonly string[]) {
  if (!tickets.length) return [];

  const review = createProjectSourceReview(db, projectId);
  const rows = db.prepare(`
    SELECT d.id, d.title, d.decision, d.outcome, d.ts, d.source_ids, d.source_document_id,
      json_group_array(DISTINCT upper(ref.value)) AS ticket_keys
    FROM decisions d
    JOIN json_each(CASE WHEN json_valid(d.source_ids) THEN d.source_ids ELSE '[]' END) ref
      ON ref.type = 'text' AND upper(ref.value) IN (SELECT value FROM json_each(@tickets))
    WHERE d.project_id = @projectId AND NULLIF(trim(d.decision), '') IS NOT NULL
      AND (d.source_document_id IS NULL OR EXISTS (SELECT 1 FROM documents doc
        WHERE doc.id = d.source_document_id AND doc.project_id = d.project_id AND doc.quarantined_at IS NULL))
    GROUP BY d.id
    ORDER BY datetime(d.ts) DESC, d.id DESC
  `).iterate({ projectId, tickets: JSON.stringify(tickets) }) as Iterable<SavedDecision>;

  const matches = [];
  for (const row of rows) {
    if (review.savedDecision(row.source_ids, row.source_document_id).length) continue;
    matches.push({
      ticketKeys: JSON.parse(row.ticket_keys) as string[],
      entry: {
        id: row.id,
        href: `/decisions?decision=${row.id}`,
        title: row.title || "Untitled decision",
        decision: row.decision.length > 500 ? `${row.decision.slice(0, 497)}…` : row.decision,
        outcome: row.outcome,
        savedAt: row.ts,
      },
    });
    if (matches.length === 8) break;
  }
  return matches;
}
