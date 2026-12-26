import type { Database } from "better-sqlite3";
import { extractScrumTickets, findScrumDecisionMemory } from "./agents/scrumDecisionMemory";

type Assumption = {
  text: string;
  why_load_bearing: string;
  risk: string;
  stated_or_implicit: string;
};

// Snapshot before inference so a revision during generation is still visible.
export function preparePlan(db: Database, project: number, title: string, plan: string) {
  const tickets = extractScrumTickets(plan);
  const baseline = new Map(tickets.slice(0, 8).map(ticket =>
    [ticket, findScrumDecisionMemory(db, project, [ticket])] as const));

  return db.transaction((items: Assumption[]) => {
    const planId = Number(db.prepare("INSERT INTO plans(project_id,title,content) VALUES(?,?,?)")
      .run(project, title, plan).lastInsertRowid);
    const insert = db.prepare(`INSERT INTO assumptions(plan_id,text,why_load_bearing,risk,stated_or_implicit)
      VALUES(?,?,?,?,?)`);
    const link = db.prepare(`INSERT OR IGNORE INTO assumption_dependencies
      (project_id,assumption_id,decision_id,ticket,via) VALUES(?,?,?,?,?)`);
    for (const item of items) {
      const id = insert.run(planId, item.text ?? "", item.why_load_bearing ?? "",
        item.risk ?? "medium", item.stated_or_implicit ?? "implicit").lastInsertRowid;
      if (typeof item.text !== "string" || !item.text.trim()) continue;
      const explicit = extractScrumTickets(item.text);
      // Never infer a ticket from an ambiguous plan or a model-invented key.
      const keys = explicit.length ? explicit : tickets.length === 1 ? tickets : [];
      for (const ticket of keys) {
        for (const match of baseline.get(ticket) ?? []) {
          if (!match.relatedVia || !keys.includes(match.relatedVia.to))
            link.run(project, id, match.entry.id, ticket, match.relatedVia?.to ?? null);
        }
      }
    }
    return planId;
  });
}

export type AssumptionWarning = {
  assumptionId: number;
  text: string;
  originalId: number;
  ticket: string;
  via: string | null;
};

export function assumptionWarnings(db: Database, project: number) {
  // Start only from changed baselines. Follow revisions to a single current card.
  const rows = db.prepare(`
    WITH RECURSIVE changes(assumptionId,originalId,ticket,via,currentId) AS (
      SELECT dep.assumption_id,dep.decision_id,dep.ticket,dep.via,v.decision_id
      FROM assumption_dependencies dep
      JOIN decisions original ON original.id=dep.decision_id AND original.project_id=@project
      JOIN decision_versions v ON v.previous_id=dep.decision_id AND v.project_id=@project
      WHERE dep.project_id=@project AND (dep.via IS NULL OR EXISTS (
        SELECT 1 FROM jira_ticket_links j WHERE j.project_id=@project
          AND j.ticket=min(dep.ticket,dep.via) AND j.related=max(dep.ticket,dep.via)
      ))
      UNION
      SELECT c.assumptionId,c.originalId,c.ticket,c.via,v.decision_id FROM changes c
      JOIN decision_versions v ON v.previous_id=c.currentId AND v.project_id=@project
    )
    SELECT c.*,a.text FROM changes c
    JOIN assumptions a ON a.id=c.assumptionId
    JOIN plans p ON p.id=a.plan_id AND p.project_id=@project
    JOIN decisions d ON d.id=c.currentId AND d.project_id=@project
    WHERE NOT EXISTS (SELECT 1 FROM decision_versions v
      WHERE v.previous_id=c.currentId AND v.project_id=@project)
    ORDER BY c.assumptionId,c.via IS NOT NULL,c.ticket
  `).all({project}) as (AssumptionWarning & {currentId:number})[];
  const byDecision = new Map<number, AssumptionWarning[]>();
  for (const {currentId, ...warning} of rows) {
    const list = byDecision.get(currentId) ?? [];
    // Keep every path in storage but display only the first surviving one.
    if (list.at(-1)?.assumptionId !== warning.assumptionId) list.push(warning);
    byDecision.set(currentId, list);
  }
  return byDecision;
}
