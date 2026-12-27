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

export const RESOLUTION_STATES = ["valid", "needs-revision", "invalid"] as const;
export type ResolutionStatus = (typeof RESOLUTION_STATES)[number];

export type AssumptionResolution = {
  status: ResolutionStatus;
  reviewedBy: string | null;
  reviewedAt: string;
};

export type AssumptionWarning = {
  assumptionId: number;
  text: string;
  originalId: number;
  ticket: string;
  via: string | null;
  // null => still needs a human recheck; set => resolved against THIS decision
  // version (reopens automatically when the decision changes again).
  resolution: AssumptionResolution | null;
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
    SELECT c.assumptionId,c.originalId,c.ticket,c.via,c.currentId,a.text,
      res.status AS resolutionStatus, res.reviewed_at AS resolvedAt, rm.name AS resolvedBy
    FROM changes c
    JOIN assumptions a ON a.id=c.assumptionId
    JOIN plans p ON p.id=a.plan_id AND p.project_id=@project
    JOIN projects proj ON proj.id=p.project_id
    JOIN decisions d ON d.id=c.currentId AND d.project_id=@project
    LEFT JOIN assumption_resolutions res ON res.project_id=@project
      AND res.assumption_id=c.assumptionId AND res.decision_id=c.currentId
    LEFT JOIN members rm ON rm.id=res.reviewed_by AND rm.team_id=proj.team_id
    WHERE NOT EXISTS (SELECT 1 FROM decision_versions v
      WHERE v.previous_id=c.currentId AND v.project_id=@project)
    ORDER BY c.assumptionId,c.via IS NOT NULL,c.ticket
  `).all({project}) as (Omit<AssumptionWarning,"resolution"> & {
    currentId:number; resolutionStatus:ResolutionStatus|null; resolvedAt:string|null; resolvedBy:string|null;
  })[];
  const byDecision = new Map<number, AssumptionWarning[]>();
  for (const row of rows) {
    const { currentId, resolutionStatus, resolvedAt, resolvedBy, ...rest } = row;
    const warning: AssumptionWarning = {
      ...rest,
      resolution: resolutionStatus
        ? { status: resolutionStatus, reviewedBy: resolvedBy, reviewedAt: resolvedAt as string }
        : null,
    };
    const list = byDecision.get(currentId) ?? [];
    // Keep every path in storage but display only the first surviving one.
    if (list.at(-1)?.assumptionId !== warning.assumptionId) list.push(warning);
    byDecision.set(currentId, list);
  }
  return byDecision;
}

export type ResolveInput = {
  assumptionId: number;
  decisionId: number; // the current successor the warning is shown on
  status: ResolutionStatus;
  memberId: number | null;
  explanation?: string | null;
};

/**
 * Record (or update) a human resolution of an assumption warning. The warning
 * must currently exist on exactly `decisionId` (the live successor) — a stale
 * submission against a decision that has since changed is rejected, so a
 * resolution can never silently attach to the wrong version. Re-submitting is
 * idempotent (upsert), which also covers duplicate clicks and status changes.
 */
export function resolveAssumption(db: Database, project: number, input: ResolveInput) {
  return db.transaction(() => saveResolution(db, project, input)).immediate();
}

function saveResolution(db: Database, project: number, input: ResolveInput) {
  const owned = db.prepare(
    "SELECT 1 FROM assumptions a JOIN plans p ON p.id=a.plan_id WHERE a.id=? AND p.project_id=?"
  ).get(input.assumptionId, project);
  if (!owned) return { status: 404, error: "Assumption not found in this project." };

  const live = (assumptionWarnings(db, project).get(input.decisionId) ?? [])
    .some((w) => w.assumptionId === input.assumptionId);
  if (!live) {
    return { status: 409, error: "This warning has changed. Refresh the decisions view and review it again." };
  }

  db.prepare(`
    INSERT INTO assumption_resolutions(project_id,assumption_id,decision_id,status,reviewed_by,explanation)
    VALUES(@project,@assumptionId,@decisionId,@status,@memberId,@explanation)
    ON CONFLICT(project_id,assumption_id,decision_id) DO UPDATE SET
      status=excluded.status, reviewed_by=excluded.reviewed_by,
      reviewed_at=CURRENT_TIMESTAMP, explanation=excluded.explanation
  `).run({
    project, assumptionId: input.assumptionId, decisionId: input.decisionId,
    status: input.status, memberId: input.memberId, explanation: input.explanation ?? null,
  });
  return { status: 200 };
}
