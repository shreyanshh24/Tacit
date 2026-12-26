import type { Database } from "better-sqlite3";
import type { DecisionRow } from "./db";
import { createProjectSourceReview } from "./sourceAudit";

type Change = { id: number; reason: string } & (
  { replacementId: number } | { text: string; title?: string }
);

export function supersedeDecision(db: Database, project: number, member: number, change: Change) {
  return db.transaction(() => {
    const read = db.prepare("SELECT * FROM decisions WHERE project_id=? AND id=?");
    const get = (id: number) => read.get(project,id) as DecisionRow | undefined;
    const previous = get(change.id);
    const replacement = "replacementId" in change ? get(change.replacementId) : undefined;
    if (!previous || ("replacementId" in change && !replacement))
      return {status:404, error:"Decision not found in this project."};

    // Append only to a current tip. A standalone target cannot form a cycle
    // or silently renumber an existing chain. Serialize competing writers.
    const outgoing = db.prepare("SELECT 1 FROM decision_versions WHERE previous_id=?");
    const incoming = db.prepare("SELECT version FROM decision_versions WHERE decision_id=?").pluck();
    if (outgoing.get(previous.id) || (replacement &&
      (outgoing.get(replacement.id) || incoming.get(replacement.id) || replacement.id === previous.id)))
      return {status:409, error:"This version has already changed. Refresh and select an independent decision."};

    const review = createProjectSourceReview(db,project);
    const document = db.prepare("SELECT 1 FROM documents WHERE project_id=? AND id=? AND quarantined_at IS NULL");
    for (const row of [previous,replacement]) {
      if (!row) continue;
      if (!row.decision?.trim() || review.savedDecision(row.source_ids,row.source_document_id).length ||
          (row.source_document_id != null && !document.get(project,row.source_document_id)))
        return {status:409, error:"A decision is empty or has an unavailable or flagged source."};
    }

    const version = Number(incoming.get(previous.id) ?? 1) + 1;
    // A human revision inherits ticket scope through the link. It must never
    // attribute new words to the document cited by an older version.
    const decisionId = "text" in change
      ? Number(db.prepare(`INSERT INTO decisions(project_id,title,decision,outcome,source_ids,ts)
          VALUES(?,?,?,'active','[]',CURRENT_TIMESTAMP)`)
        .run(project,change.title || previous.title,change.text).lastInsertRowid)
      : change.replacementId;
    db.prepare(`INSERT INTO decision_versions(project_id,previous_id,decision_id,version,changed_by,reason)
      VALUES(?,?,?,?,?,?)`).run(project,previous.id,decisionId,version,member,change.reason);
    return {status:201,decisionId,version};
  }).immediate();
}
