import {sql,sqliteDriver,type Steps} from "./sqlDriver";
import {requireProjectId,type ProjectId} from "./projectScope";
import type { Database } from "better-sqlite3";
import type { JiraDocument } from "./jira";

// One unordered pair per explicit Jira "Relates" link. No text inference.
// Called inside the import transaction, after the project's key is updated.
export function refreshJiraLinks(db: Database, project: number, prefix: string,
  issues: JiraDocument[], deleted: string[]) {
  sqliteDriver(db).runSync(linkSteps(false,requireProjectId(project),prefix,issues,deleted));
}

export type LinkedTicket=Pick<JiraDocument,"source_id"|"relatedKeys">;
export function* linkSteps(pg:boolean,project:ProjectId,prefix:string,issues:LinkedTicket[],deleted:string[]):Steps<void>{
  requireProjectId(project);
  if(pg) yield sql("SELECT id FROM @.projects WHERE id=? FOR UPDATE",project);
  const keys = new Set(issues.map(issue => issue.source_id).filter(key =>
    key.startsWith(prefix + "-") && /^[A-Z][A-Z0-9_]*-[1-9]\d*$/.test(key)));
  const touched=[...keys,...deleted];
  if(!touched.length) return;
  const set=pg?"=ANY(?::text[])":"IN (SELECT value FROM json_each(?))";
  const values=pg?touched:JSON.stringify(touched);
  yield sql(`DELETE FROM @.jira_ticket_links WHERE project_id=? AND
    (ticket ${set} OR related ${set})`,project,values,values);
  for (const {source_id: a,relatedKeys} of issues) {
    if (!keys.has(a)) continue;
    for (const b of relatedKeys) {
      if (a === b || !keys.has(b)) continue;
      yield sql("INSERT INTO @.jira_ticket_links(project_id,ticket,related) VALUES(?,?,?) ON CONFLICT DO NOTHING",
        project,a<b?a:b,a<b?b:a);
    }
  }
}

export type RelatedPath = {from: string; to: string};

export function relatedTickets(db: Database, projectId: number, tickets: readonly string[]) {
  const active = (column: string) => `EXISTS (SELECT 1 FROM documents d
    WHERE d.project_id=@project AND d.source='jira' AND d.source_id=edges.${column}
    AND d.quarantined_at IS NULL AND d.superseded_at IS NULL AND d.source_deleted_at IS NULL)`;
  return db.prepare(`
    WITH requested AS (SELECT value FROM json_each(@tickets)),
    edges(origin,target) AS (
      SELECT ticket,related FROM jira_ticket_links
        WHERE project_id=@project AND ticket IN requested
      UNION ALL
      SELECT related,ticket FROM jira_ticket_links
        WHERE project_id=@project AND related IN requested
    )
    SELECT min(origin) AS "from", target AS "to" FROM edges
    WHERE target NOT IN requested AND ${active("origin")} AND ${active("target")}
    GROUP BY target ORDER BY target LIMIT 5
  `).all({project:projectId,tickets:JSON.stringify(tickets)}) as RelatedPath[];
}
