import {id} from "./database";
import {sql,type Row,type Steps,type postgresDriver} from "./sqlDriver";
import {eligible} from "./decisionVersions";
import {mergeRelated,type Match} from "./agents/scrumDecisionMemory";
import {successorSql,type SupersededSource} from "./currentDecisions";
import {parseJson} from "./sourceAudit";
import type {RelatedPath} from "./jiraLinks";

type Query=ReturnType<typeof postgresDriver>["query"];

// The read-only verification pool cannot start write transactions.
async function read<T>(query:Query,steps:Steps<T>){
  let step=steps.next();
  while(!step.done) step=steps.next(await query(step.value));
  return step.value;
}

async function exact(query:Query,project:number,keys:readonly string[]){
  const matches:Match[]=[];
  if(!keys.length) return matches;
  const rows=await query(sql(`WITH RECURSIVE scope(id,ticket,refs) AS (
    SELECT l.decision_id,l.ticket,d.source_ids FROM @.decision_ticket_links l
      JOIN @.decisions d ON d.project_id=l.project_id AND d.id=l.decision_id
      WHERE l.project_id=? AND l.ticket=ANY(?::text[])
    UNION
    SELECT v.decision_id,s.ticket,s.refs FROM scope s
      JOIN @.decision_versions v ON v.previous_id=s.id AND v.project_id=?
  )
  SELECT d.id,d.title,d.decision,d.outcome,d.ts,d.source_ids,d.source_document_id,s.ticket,s.refs
    FROM scope s JOIN @.decisions d ON d.id=s.id AND d.project_id=?
    LEFT JOIN @.decision_versions v ON v.decision_id=d.id AND v.project_id=d.project_id
    WHERE NOT EXISTS(SELECT 1 FROM @.decision_versions n WHERE n.project_id=d.project_id AND n.previous_id=d.id)
    ORDER BY coalesce(v.changed_at,d.ts) DESC NULLS LAST,d.id DESC`,project,keys,project,project));
  const grouped=new Map<number,{row:Row;order:Map<string,number>}>();
  for(const row of rows){
    const refs=parseJson(row.refs as string|null);
    const position=Array.isArray(refs)?refs.findIndex(k=>typeof k==="string" && k.toUpperCase()===row.ticket):-1;
    if(position<0) continue;
    const key=id(row.id),ticket=String(row.ticket);
    const group=grouped.get(key)??{row,order:new Map<string,number>()};
    group.order.set(ticket,Math.min(position,group.order.get(ticket)??Infinity));
    grouped.set(key,group);
  }
  for(const [key,{row,order}] of grouped){
    if(!await read(query,eligible(project,row,true))) continue;
    const decision=String(row.decision);
    const ticketKeys=[...order.keys()].sort((a,b)=>order.get(a)!-order.get(b)! || (a<b?-1:1));
    matches.push({ticketKeys,entry:{id:key,href:"/decisions?decision="+key,title:String(row.title||"Untitled decision"),
      decision:decision.length>500?decision.slice(0,497)+"…":decision,
      outcome:row.outcome as string|null,savedAt:row.ts as string|null}});
    if(matches.length===8) break;
  }
  return matches;
}

export async function graphMemory(query:Query,project:number,keys:readonly string[]){
  const direct=await exact(query,project,keys);
  if(!keys.length || direct.length===8) return direct;
  const paths=await query(sql(`WITH edges(origin,target) AS (
    SELECT ticket,related FROM @.jira_ticket_links WHERE project_id=? AND ticket=ANY(?::text[])
    UNION ALL SELECT related,ticket FROM @.jira_ticket_links WHERE project_id=? AND related=ANY(?::text[])
  ), active AS (
    SELECT source_id FROM @.documents WHERE project_id=? AND source='jira'
    AND quarantined_at IS NULL AND superseded_at IS NULL AND source_deleted_at IS NULL
  )
  SELECT min(origin) AS "from",target AS "to" FROM edges WHERE NOT(target=ANY(?::text[]))
    AND origin IN (SELECT source_id FROM active) AND target IN (SELECT source_id FROM active)
    GROUP BY target ORDER BY target LIMIT 5`,project,keys,project,keys,project,keys)) as unknown as RelatedPath[];
  return mergeRelated(direct,paths,await exact(query,project,paths.map(p=>p.to)));
}

// Reuse the same recursive walk as SQLite, binding the project once in a CTE.
const walk=successorSql.replace("WITH RECURSIVE","WITH RECURSIVE selected(pid) AS (SELECT CAST(? AS bigint)),")
  .replaceAll("@projectId","(SELECT pid FROM selected)")
  .replace("IN (SELECT value FROM json_each(@docIds))","=ANY(?::bigint[])")
  .replace(/\b(decision_versions|decisions|documents)\b/g,"@.$1");

export async function graphSuccessors(query:Query,project:number,docs:readonly number[]){
  const map=new Map<number,SupersededSource[]>();
  if(!docs.length) return map;
  for(const r of await query(sql(walk,project,docs))){
    const allowed=!!r.currentDecisionId && await read(query,eligible(project,{...r,decision:r.currentDecision},true));
    const documentId=id(r.documentId);
    const entries=map.get(documentId)??[];
    entries.push({documentId,supersededDecisionId:id(r.supersededDecisionId),previousTitle:r.previousTitle as string|null,
      direct:Number(r.direct),currentDecisionId:allowed?id(r.currentDecisionId):null,
      currentDocumentId:allowed&&r.currentDocumentId!=null?id(r.currentDocumentId):null,
      currentTitle:allowed?r.currentTitle as string|null:null,currentDecision:allowed?r.currentDecision as string:null,
      changeReason:allowed?r.changeReason as string|null:null});
    map.set(documentId,entries);
  }
  return map;
}
