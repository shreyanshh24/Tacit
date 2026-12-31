import type {Database} from "better-sqlite3";
import type {DecisionRow} from "./db";
import {id,type PgExecutor} from "./database";
import {requireProjectId,type ProjectId} from "./projectScope";
import {postgresDriver,sqliteDriver,sql,type Transaction} from "./sqlDriver";
import {eligible,revisionSteps,type Change} from "./decisionVersions";
import {warningQuery,groupWarnings,resolutionSteps,type ResolveInput} from "./assumptionChanges";

import {linkSteps,type LinkedTicket} from "./jiraLinks";
import {graphMemory,graphSuccessors} from "./postgresGraph";
import {findScrumDecisionMemory,extractScrumTickets,type Match} from "./agents/scrumDecisionMemory";
import {supersededSourceMap} from "./currentDecisions";
import {planSteps,type Assumption} from "./assumptionChanges";
import {processedQuery,extractSteps} from "./decisionExtractionStore";

export function sqliteDecisions(db:Database){
  return decisions(sqliteDriver(db),db);
}
export function postgresDecisions(pg:PgExecutor,transaction?:Transaction){
  return decisions(postgresDriver(pg,transaction));
}

function decisions({query,run}:ReturnType<typeof postgresDriver>,db?:Database){
  const pg=!db;
  async function memory(project:ProjectId,keys:readonly string[]){
    requireProjectId(project);
    return db?findScrumDecisionMemory(db,project,keys):graphMemory(query,project,keys);
  }
  // Tips of every version chain, newest first. Text only: callers rank these and
  // must read the winners through current(), which applies source review rules.
  async function tips(project:ProjectId){
    return await query(sql(`SELECT d.id,d.title,d.decision FROM @.decisions d
      WHERE d.project_id=? AND NULLIF(trim(d.decision),'') IS NOT NULL
      AND NOT EXISTS(SELECT 1 FROM @.decision_versions n WHERE n.project_id=d.project_id AND n.previous_id=d.id)
      ORDER BY d.ts DESC NULLS LAST,d.id DESC LIMIT 1000`,requireProjectId(project))) as unknown as {id:number;title:string|null;decision:string}[];
  }
  /** Load decisions by ID in the given order, dropping replaced, foreign or flagged ones. */
  async function current(project:ProjectId,ids:readonly number[]){
    requireProjectId(project);
    const matches:Match[]=[];
    for(const key of ids){
      const [row]=await query(sql(`SELECT d.* FROM @.decisions d WHERE d.project_id=? AND d.id=?
        AND NOT EXISTS(SELECT 1 FROM @.decision_versions n WHERE n.project_id=d.project_id AND n.previous_id=d.id)`,project,id(key)));
      if(!row) continue;
      const steps=eligible(project,row,pg);
      let step=steps.next();
      while(!step.done) step=steps.next(await query(step.value));
      if(!step.value) continue;
      const decision=String(row.decision);
      matches.push({ticketKeys:[],entry:{id:id(row.id),href:"/decisions?decision="+id(row.id),
        title:String(row.title||"Untitled decision"),decision:decision.length>500?decision.slice(0,497)+"…":decision,
        outcome:row.outcome as string|null,savedAt:row.ts as string|null}});
    }
    return matches;
  }
  return {
    memory,tips,current,
    async successors(project:ProjectId,ids:readonly number[]){
      requireProjectId(project);
      return db?supersededSourceMap(db,project,ids):graphSuccessors(query,project,ids);
    },
    async plan(project:ProjectId,title:string,plan:string,lookup=memory){
      const baseline=new Map<string,Match[]>();
      for(const ticket of extractScrumTickets(plan).slice(0,8)) baseline.set(ticket,await lookup(project,[ticket]));
      return (items:Assumption[])=>run(planSteps(project,title,plan,baseline,items));
    },
    async processed(project:ProjectId,key:string,hash:string){
      return (await query(processedQuery(project,key,hash))).length>0;
    },
    extract(...args:Parameters<typeof extractSteps> extends [boolean,...infer Args]?Args:never){
      return run(extractSteps(pg,...args));
    },
    async history(project:ProjectId){
      const rows=await query(sql(`
        SELECT d.*,COALESCE(v.version,1) AS version,v.previous_id AS replaces,
          successor.decision_id AS "supersededBy",v.changed_by AS "changedBy",m.name AS "changedByName",
          v.changed_at AS "changedAt",v.reason AS "changeReason",
          (SELECT s.name FROM @.documents x JOIN @.members s ON s.id=x.member_id AND s.team_id=p.team_id
            WHERE x.project_id=d.project_id AND x.id=d.source_document_id) AS "savedByName"
        FROM @.decisions d
        LEFT JOIN @.decision_versions v ON v.project_id=d.project_id AND v.decision_id=d.id
        LEFT JOIN @.decision_versions successor ON successor.project_id=d.project_id AND successor.previous_id=d.id
        LEFT JOIN @.projects p ON p.id=d.project_id
        LEFT JOIN @.members m ON m.id=v.changed_by AND m.team_id=p.team_id
        WHERE d.project_id=? ORDER BY COALESCE(v.changed_at,d.ts) DESC NULLS LAST,d.id DESC`,requireProjectId(project)));
      return rows.map(r=>({
        ...r as unknown as DecisionRow,
        version:id(r.version),replaces:r.replaces==null?null:id(r.replaces),
        supersededBy:r.supersededBy==null?null:id(r.supersededBy),
        changedBy:r.changedBy==null?null:id(r.changedBy),
        changedByName:r.changedByName as string|null,savedByName:r.savedByName as string|null,changedAt:r.changedAt as string|null,changeReason:r.changeReason as string|null,
      }));
    },
    async list(project:ProjectId){
      return await query(sql("SELECT * FROM @.decisions WHERE project_id=? ORDER BY ts DESC NULLS LAST,id DESC",requireProjectId(project))) as unknown as DecisionRow[];
    },
    async source(project:ProjectId,key:number){
      const [row]=await query(sql("SELECT source_ids,source_document_id FROM @.decisions WHERE project_id=? AND id=?",requireProjectId(project),id(key)));
      return row as Pick<DecisionRow,"source_ids"|"source_document_id">|undefined;
    },
    refreshLinks(project:ProjectId,prefix:string,issues:LinkedTicket[],deleted:string[]){
      return run(linkSteps(pg,project,prefix,issues,deleted));
    },
    async links(project:ProjectId){
      requireProjectId(project);
      const tickets=await query(sql("SELECT ticket,decision_id FROM @.decision_ticket_links WHERE project_id=? ORDER BY ticket,decision_id",project));
      const related=await query(sql("SELECT ticket,related FROM @.jira_ticket_links WHERE project_id=? ORDER BY ticket,related",project));
      return {tickets,related};
    },
    async warnings(project:ProjectId){
      return groupWarnings(await query(warningQuery(project,pg)));
    },
    revise(project:ProjectId,member:number,change:Change){
      return run(revisionSteps(project,member,change,pg));
    },
    resolve(project:ProjectId,input:ResolveInput){
      return run(resolutionSteps(project,input,pg));
    },
  };
}
