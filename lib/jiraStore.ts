import type {ProjectRow} from "./db";
import type {JiraDocument} from "./jira";
import {linkSteps} from "./jiraLinks";
import {requireProjectId} from "./projectScope";
import {sql,type Steps} from "./sqlDriver";
import {rows,timestamp,type Execute} from "./operationDriver";

type Snapshot={id:number;source_id:string};
const active="d.project_id=? AND d.source='jira' AND d.source_id=? AND d.quarantined_at IS NULL AND d.superseded_at IS NULL";
const cited="EXISTS(SELECT 1 FROM @.decisions c WHERE c.project_id=d.project_id AND c.source_document_id=d.id)";

export function jiraOperations<A extends boolean>(exec:Execute<A>,pg:boolean){
  return {
    jiraSnapshot:(project:number,keys:string[])=>exec(rows<Snapshot>(sql(`SELECT id,source_id FROM @.documents
      WHERE project_id=? AND source='jira' AND source_deleted_at IS NULL
      AND source_id ${pg?"=ANY(?::text[])":"IN (SELECT value FROM json_each(?))"} ORDER BY id`,
      requireProjectId(project),pg?keys:JSON.stringify(keys)))),
    publishJira(project:ProjectRow,member:number,key:string,issues:JiraDocument[],embeddings:Buffer[],
      confirmed:string[],candidates:Snapshot[]){
      return exec((function*():Steps<number|null>{
        const p=requireProjectId(project.id);
        // An import may spend minutes fetching Jira and embedding text. Check
        // the original owner and connection again before changing any rows.
        const [current]=yield sql(`SELECT jira_base_url,jira_email,jira_token,jira_project_key FROM @.projects
          WHERE id=? AND team_id=? AND owner_member_id=?`+(pg?" FOR UPDATE":""),p,project.team_id,member);
        if(!current || member!==project.owner_member_id ||
          current.jira_base_url!==project.jira_base_url || current.jira_email!==project.jira_email ||
          current.jira_token!==project.jira_token || current.jira_project_key!==project.jira_project_key) return null;
        const column=pg?"embedding_blob":"embedding";
        const now=timestamp();
        for(const [i,issue] of issues.entries()){
          const ref=issue.source_id;
          const [keep]=yield sql(`SELECT d.id FROM @.documents d WHERE ${active}
            AND d.title IS NOT DISTINCT FROM ? AND d.author IS NOT DISTINCT FROM ? AND d.ts IS NOT DISTINCT FROM ?
            AND d.content=? ORDER BY ${cited} DESC,d.id DESC LIMIT 1`,p,ref,issue.title,issue.author,issue.ts,issue.content);
          yield sql("UPDATE @.documents SET source_deleted_at=NULL WHERE project_id=? AND source='jira' AND source_id=? AND source_deleted_at IS NOT NULL",p,ref);
          yield sql("DELETE FROM @.jira_issue_deletions WHERE project_id=? AND issue_key=?",p,ref);
          const replaced=active+" AND d.id IS DISTINCT FROM ?";
          yield sql(`UPDATE @.documents AS d SET superseded_at=? WHERE ${replaced} AND ${cited}`,now,p,ref,keep?.id??null);
          yield sql(`DELETE FROM @.documents AS d WHERE ${replaced}`,p,ref,keep?.id??null);
          if(keep) yield sql(`UPDATE @.documents SET ${column}=?${pg?",embedding_text=NULL":""} WHERE id=? AND project_id=?`,embeddings[i],keep.id,p);
          else yield sql(`INSERT INTO @.documents(source,source_id,author,ts,title,content,${column},project_id,member_id)
            VALUES('jira',?,?,?,?,?,?,?,?)`,ref,issue.author,issue.ts,issue.title,issue.content,embeddings[i],p,member);
        }

        const retired=new Set<string>();
        const confirmedAt=new Date().toISOString();
        const allowed=new Set(confirmed);
        for(const candidate of candidates){
          if(!allowed.has(candidate.source_id)) continue;
          const where="d.id=? AND d.project_id=? AND d.source='jira' AND d.source_id=? AND d.source_deleted_at IS NULL";
          const args=[candidate.id,p,candidate.source_id];
          const archived=yield sql(`UPDATE @.documents AS d SET superseded_at=COALESCE(d.superseded_at,?),source_deleted_at=?
            WHERE ${where} AND (d.quarantined_at IS NOT NULL OR ${cited}) RETURNING id`,now,confirmedAt,...args);
          const removed=yield sql(`DELETE FROM @.documents AS d WHERE ${where} RETURNING id`,...args);
          if(archived.length || removed.length) retired.add(candidate.source_id);
        }
        for(const ref of confirmed) yield sql(`INSERT INTO @.jira_issue_deletions(project_id,issue_key,confirmed_at)
          SELECT ?,?,? WHERE NOT EXISTS(SELECT 1 FROM @.documents d WHERE ${active}) ON CONFLICT DO NOTHING`,p,ref,confirmedAt,p,ref);
        if(pg && key!==current.jira_project_key) yield sql("DELETE FROM @.jira_ticket_links WHERE project_id=?",p);
        yield sql("UPDATE @.projects SET jira_project_key=? WHERE id=?",key,p);
        yield* linkSteps(pg,p,key,issues,confirmed);
        return retired.size;
      })(),true);
    },
  };
}
