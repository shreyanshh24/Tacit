import {sqliteDriver,sql,type Steps,type Row} from "./sqlDriver";
import {requireProjectId} from "./projectScope";
import {memberLock} from "./decisionVersions";
import type { Database } from "better-sqlite3";
import { extractScrumTickets, findScrumDecisionMemory } from "./agents/scrumDecisionMemory";

export type Assumption = {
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

  return (items:Assumption[])=>sqliteDriver(db).runSync(planSteps(project,title,plan,baseline,items));
}

export function* planSteps(project:number,title:string,plan:string,
  baseline:Map<string,ReturnType<typeof findScrumDecisionMemory>>,items:Assumption[]):Steps<number>{
    const tickets=extractScrumTickets(plan);
    const [saved]=yield sql("INSERT INTO @.plans(project_id,title,content) VALUES(?,?,?) RETURNING id",requireProjectId(project),title,plan);
    const planId=Number(saved.id);
    for (const item of items) {
      const [savedItem]=yield sql(`INSERT INTO @.assumptions(plan_id,text,why_load_bearing,risk,stated_or_implicit)
        VALUES(?,?,?,?,?) RETURNING id`,planId,item.text??"",item.why_load_bearing??"",item.risk??"medium",item.stated_or_implicit??"implicit");
      if (typeof item.text !== "string" || !item.text.trim()) continue;
      const explicit = extractScrumTickets(item.text);
      // Never infer a ticket from an ambiguous plan or a model-invented key.
      const keys = explicit.length ? explicit : tickets.length === 1 ? tickets : [];
      for (const ticket of keys) {
        for (const match of baseline.get(ticket) ?? []) {
          if (!match.relatedVia || !keys.includes(match.relatedVia.to))
            yield sql(`INSERT INTO @.assumption_dependencies(project_id,assumption_id,decision_id,ticket,via)
              SELECT ?,?,id,?,? FROM @.decisions WHERE project_id=? AND id=?
              ON CONFLICT(project_id,assumption_id,decision_id,ticket) DO NOTHING`,
              project,savedItem.id,ticket,match.relatedVia?.to??null,project,match.entry.id);
        }
      }
    }
    return planId;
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

export function warningQuery(project:number,pg:boolean){
  return sql(`WITH RECURSIVE selected(pid) AS (SELECT CAST(? AS bigint)), changes(assumption_id,original_id,ticket,via,current_id) AS (
      SELECT dep.assumption_id,dep.decision_id,dep.ticket,dep.via,v.decision_id
      FROM @.assumption_dependencies dep
      JOIN @.decisions original ON original.id=dep.decision_id AND original.project_id=(SELECT pid FROM selected)
      JOIN @.decision_versions v ON v.previous_id=dep.decision_id AND v.project_id=(SELECT pid FROM selected)
      WHERE dep.project_id=(SELECT pid FROM selected) AND (dep.via IS NULL OR EXISTS (
        SELECT 1 FROM @.jira_ticket_links j WHERE j.project_id=(SELECT pid FROM selected)
          AND j.ticket=${pg?'least':'min'}(dep.ticket,dep.via) AND j.related=${pg?'greatest':'max'}(dep.ticket,dep.via)
      ))
      UNION
      SELECT c.assumption_id,c.original_id,c.ticket,c.via,v.decision_id FROM changes c
      JOIN @.decision_versions v ON v.previous_id=c.current_id AND v.project_id=(SELECT pid FROM selected)
    )
    SELECT c.assumption_id,c.original_id,c.ticket,c.via,c.current_id,a.text,
      res.status AS "resolutionStatus", res.reviewed_at AS "resolvedAt", rm.name AS "resolvedBy"
    FROM changes c
    JOIN @.assumptions a ON a.id=c.assumption_id
    JOIN @.plans p ON p.id=a.plan_id AND p.project_id=(SELECT pid FROM selected)
    JOIN @.projects proj ON proj.id=p.project_id
    JOIN @.decisions d ON d.id=c.current_id AND d.project_id=(SELECT pid FROM selected)
    LEFT JOIN @.assumption_resolutions res ON res.project_id=(SELECT pid FROM selected)
      AND res.assumption_id=c.assumption_id AND res.decision_id=c.current_id
    LEFT JOIN @.members rm ON rm.id=res.reviewed_by AND rm.team_id=proj.team_id
    WHERE NOT EXISTS (SELECT 1 FROM @.decision_versions v
      WHERE v.previous_id=c.current_id AND v.project_id=(SELECT pid FROM selected))
    ORDER BY c.assumption_id,c.via IS NOT NULL,c.ticket,c.original_id
  `,requireProjectId(project));
}

export function groupWarnings(records:Row[]){
  const rows=records as unknown as {
    current_id:number;original_id:number;assumption_id:number;ticket:string;via:string|null;text:string;
    resolutionStatus:ResolutionStatus|null;resolvedAt:string|null;resolvedBy:string|null;
  }[];
  const byDecision = new Map<number, AssumptionWarning[]>();
  for (const row of rows) {
    const { current_id:currentId, assumption_id:assumptionId, original_id:originalId, resolutionStatus, resolvedAt, resolvedBy, ...rest } = row;
    const warning: AssumptionWarning = {
      ...rest, assumptionId, originalId,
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


export function assumptionWarnings(db:Database,project:number){
  return groupWarnings(sqliteDriver(db).querySync(warningQuery(project,false)));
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
  return sqliteDriver(db).runSync(resolutionSteps(project,input,false));
}

export function* resolutionSteps(project:number,input:ResolveInput,pg:boolean):Steps<{status:number;error?:string}>{
  if(!input.memberId || !(yield memberLock(project,input.memberId,pg)).length)
    return {status:403,error:"Invalid project membership."};
  const owned=yield sql("SELECT 1 FROM @.assumptions a JOIN @.plans p ON p.id=a.plan_id WHERE a.id=? AND p.project_id=?",input.assumptionId,project);
  if(!owned.length) return {status:404,error:"Assumption not found in this project."};
  const warnings=groupWarnings(yield warningQuery(project,pg));
  if(!warnings.get(input.decisionId)?.some(w=>w.assumptionId===input.assumptionId))
    return {status:409,error:"This warning has changed. Refresh the decisions view and review it again."};
  yield sql(`INSERT INTO @.assumption_resolutions(project_id,assumption_id,decision_id,status,reviewed_by,explanation,reviewed_at)
    VALUES(?,?,?,?,?,?,?) ON CONFLICT(project_id,assumption_id,decision_id) DO UPDATE SET
      status=excluded.status, reviewed_by=excluded.reviewed_by,
      reviewed_at=excluded.reviewed_at, explanation=excluded.explanation`,
    project,input.assumptionId,input.decisionId,input.status,input.memberId,input.explanation??null,new Date().toISOString().slice(0,19).replace('T',' '));
  return {status:200};
}
