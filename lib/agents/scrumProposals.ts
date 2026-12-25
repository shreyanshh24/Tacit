import { createHash } from "node:crypto";
import type { Database } from "better-sqlite3";

const clean = (value: unknown) => typeof value === "string" ? value.trim() : "";

function pairs(value: unknown, first: string, second: string) {
  if (!Array.isArray(value)) return [];
  return value.filter(item => clean(item?.[first])).map(item => ({
    [first]: clean(item[first]), [second]: clean(item[second]),
  }));
}

export function queueScrumProposals(db: Database, project: number, run: number,
  transcript: { name: string; text: string }, keys: string[], suggestions: unknown) {
  if (!Array.isArray(suggestions) || !suggestions.length) return [];
  return db.transaction(() => {
    const titles: string[] = [];
    const exists = db.prepare("SELECT 1 FROM decisions WHERE project_id=? AND title=?");
    const insert = db.prepare(`INSERT INTO scrum_proposals(project_id, run_id, fingerprint, payload)
      VALUES (?,?,?,?) ON CONFLICT(project_id,fingerprint) DO NOTHING`);
    for (const d of suggestions) {
      const title = clean(d?.title), decision = clean(d?.decision);
      if (!title || !decision || exists.get(project, title)) continue;
      const mentioned = new Set(Array.isArray(d.ticketKeys)
        ? d.ticketKeys.map((key: unknown) => clean(key).toUpperCase()) : []);
      const sources = keys.filter(key => mentioned.has(key));
      if (!sources.length) sources.push(transcript.name);
      const payload = JSON.stringify({
        title, decision, sources, reasoning: clean(d.reasoning),
        outcome: ["active","killed","succeeded","failed","unknown"].includes(d.outcome) ? d.outcome : "unknown",
        alternatives: pairs(d.alternatives, "option", "why_rejected"),
        people: pairs(d.people, "name", "role_in_decision"),
      });
      const fingerprint = createHash("sha256").update(JSON.stringify([
        transcript.name, transcript.text, title, decision,
      ])).digest("hex");
      if (!titles.length) db.prepare("INSERT OR IGNORE INTO scrum_evidence VALUES (?,?,?)")
        .run(run, transcript.name, transcript.text);
      if (insert.run(project, run, fingerprint, payload).changes) titles.push(title);
    }
    if (!titles.length) db.prepare("DELETE FROM scrum_evidence WHERE run_id=? AND NOT EXISTS (SELECT 1 FROM scrum_proposals WHERE run_id=?)").run(run, run);
    return titles;
  }).immediate();
}

export function reviewProposal(db: Database, project: number, reviewer: number, id: number,
  action: "approve" | "reject") {
  return db.transaction(() => {
    const row = db.prepare("SELECT status,payload,created_at FROM scrum_proposals WHERE project_id=? AND id=?")
      .get(project, id) as { status: string; payload: string; created_at: string } | undefined;
    if (!row) return { status: 404, error: "Proposal not found." };
    if (row.status !== "pending") return { status: 409, error: "Already reviewed." };
    let decisionId = null;
    if (action === "approve") {
      const d = JSON.parse(row.payload);
      if (db.prepare("SELECT 1 FROM decisions WHERE project_id=? AND title=?").get(project, d.title)) {
        return { status: 409, error: "A decision with this title already exists. Check the log before rejecting this proposal." };
      }
      decisionId = db.prepare(`INSERT INTO decisions
        (project_id,title,decision,reasoning,outcome,alternatives,people,source_ids,ts)
        VALUES (?,?,?,?,?,?,?,?,?)`).run(project, d.title, d.decision, d.reasoning, d.outcome,
          JSON.stringify(d.alternatives), JSON.stringify(d.people), JSON.stringify(d.sources),
          row.created_at.slice(0, 10)).lastInsertRowid;
    }
    db.prepare(`UPDATE scrum_proposals SET status=?, reviewed_by=?, reviewed_at=CURRENT_TIMESTAMP,
      decision_id=? WHERE project_id=? AND id=?`).run(action === "approve" ? "approved" : "rejected",
        reviewer, decisionId, project, id);
    return { status: 200, decisionId };
  }).immediate();
}
