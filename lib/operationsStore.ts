import type {Database} from "better-sqlite3";
import type {AgentRow,AgentRunRow} from "./db";
import {id,type PgExecutor} from "./database";
import {sql,type Steps,type Transaction} from "./sqlDriver";
import {syncOperations,asyncOperations,rows,one,changed,timestamp,type Execute} from "./operationDriver";
import {approvalOperations,addOutcome} from "./approvalStore";
import {jiraOperations} from "./jiraStore";
import {connectorOperations} from "./connectorStore";
import type {Candidate} from "./agents/testOutcomes";

export function sqliteOperations(db:Database){return operations<false>(syncOperations(db),false);}
export function postgresOperations(pg:PgExecutor,tx?:Transaction){return operations<true>(asyncOperations(pg,tx),true);}

type Metric={
  provider:string;model:string|null;operation:string;status:string;attempts:number;
  input_tokens:number|null;output_tokens:number|null;total_tokens:number|null;
  first_text_ms:number|null;duration_ms:number;cost_usd:number|null;cost_source:string|null;
};
type Latest=Pick<AgentRunRow,"id"|"agent_id"|"status"|"started_at"|"finished_at"|"result"|"jira_ref"|"pr_ref">;
type Run=AgentRunRow & {github_repo:string|null};
const progressColumns={log:"log",steps_json:"steps_json",tests_json:"tests_json",github_repo:"github_repo"} as const;

function operations<A extends boolean>(exec:Execute<A>,pg:boolean){
  const scope=(p:number|null)=>p===null?"project_id IS NULL":"project_id=?";
  const params=(p:number|null)=>p===null?[]:[id(p)];
  return {
    ...approvalOperations<A>(exec,pg),
    ...jiraOperations<A>(exec,pg),
    ...connectorOperations<A>(exec,pg),
    agents:(p:number)=>exec(rows<AgentRow>(sql("SELECT * FROM @.agents WHERE project_id=? ORDER BY id DESC",id(p)))),
    latest:(p:number)=>exec(rows<Latest>(sql(`SELECT r.id,r.agent_id,r.status,r.started_at,r.finished_at,r.result,r.jira_ref,r.pr_ref FROM @.agents a JOIN @.agent_runs r ON r.id=(
      SELECT max(prev.id) FROM @.agent_runs prev WHERE prev.agent_id=a.id)
      WHERE a.project_id=? ORDER BY a.id DESC`,id(p)))),
    agent:(p:number,key:number)=>exec(one<AgentRow>(sql("SELECT * FROM @.agents WHERE project_id=? AND id=?",id(p),id(key)))),
    // Only background workers load an agent without an active browser session.
    workerAgent:(key:number)=>exec(one<AgentRow>(sql("SELECT * FROM @.agents WHERE id=?",id(key)))),
    scheduled:()=>exec(rows<AgentRow>(sql("SELECT * FROM @.agents WHERE enabled=1 AND schedule_cron IS NOT NULL AND schedule_cron<>'' ORDER BY id"))),
    watchers:()=>exec(rows<AgentRow>(sql("SELECT * FROM @.agents WHERE type='pr_security' AND enabled=1 ORDER BY id"))),
    inputs:(agent:number)=>exec(rows<{input:string|null}>(sql("SELECT input FROM @.agent_runs WHERE agent_id=?",id(agent)))),
    reviewed:(agent:number,repo:string,pr:string)=>exec(changed(sql(`SELECT 1 FROM @.agent_runs WHERE agent_id=? AND github_repo=?
      AND (pr_ref=? OR (status='done' AND result LIKE ?)) LIMIT 1`,id(agent),repo,pr,'%"pending":{"kind":"github","pr":'+Number(pr)+',%'))),
    running:(agent:number)=>exec(changed(sql("SELECT 1 FROM @.agent_runs WHERE agent_id=? AND status IN ('queued','running','cancelling') LIMIT 1",id(agent)))),
    runs:(p:number,agent:number)=>exec(rows<Run>(sql(`SELECT r.* FROM @.agent_runs r JOIN @.agents a ON a.id=r.agent_id
      WHERE a.project_id=? AND a.id=? ORDER BY r.id DESC LIMIT 20`,id(p),id(agent)))),
    run:(p:number,agent:number,key:number)=>exec(one<Run>(sql(`SELECT r.* FROM @.agent_runs r JOIN @.agents a ON a.id=r.agent_id
      WHERE a.project_id=? AND a.id=? AND r.id=?`,id(p),id(agent),key))),
    create(p:number,type:string,name:string,config:string,cron:string|null){
      return exec((function*():Steps<AgentRow>{
        const [a]=yield sql(`INSERT INTO @.agents(project_id,type,name,config,enabled,schedule_cron)
          SELECT id,?,?,?,1,? FROM @.projects WHERE id=? RETURNING *`,type,name,config,cron,id(p));
        if(!a) throw Error("Project unavailable");
        return a as unknown as AgentRow;
      })(),true);
    },
    remove(p:number,agent:number){
      return exec((function*():Steps<boolean>{
        const [owned]=yield sql("SELECT id FROM @.agents WHERE project_id=? AND id=?"+(pg?" FOR UPDATE":""),id(p),id(agent));
        if(!owned) return false;
        const protectedRuns=yield sql(`SELECT 1 FROM @.agent_runs r WHERE agent_id=? AND (status IN ('queued','running','cancelling')
          OR EXISTS(SELECT 1 FROM @.test_outcomes WHERE run_id=r.id)
          OR EXISTS(SELECT 1 FROM @.scrum_evidence WHERE run_id=r.id)) LIMIT 1`,agent);
        if(protectedRuns.length) return false;
        yield sql("DELETE FROM @.agent_runs WHERE agent_id=?",agent);
        yield sql("DELETE FROM @.agents WHERE id=? AND project_id=?",agent,p);
        return true;
      })(),true);
    },
    begin(p:number|null,agent:number,trigger:string,input:string){
      return exec((function*():Steps<number|undefined>{
        // PostgreSQL needs a row lock before checking for an overlapping job.
        // SQLite already holds the immediate write transaction.
        if(trigger!=="manual"){
          if(pg && !(yield sql("SELECT id FROM @.agents WHERE id=? AND "+scope(p)+" FOR UPDATE",id(agent),...params(p))).length) return;
          const active=yield sql("SELECT 1 FROM @.agent_runs WHERE agent_id=? AND trigger IN ('schedule','scan','watcher') AND status='running' AND input=? LIMIT 1",agent,input);
          if(active.length) return;
        }
        const [r]=yield sql(`INSERT INTO @.agent_runs(agent_id,status,trigger,input,started_at,log)
          SELECT id,'running',?,?,?,'' FROM @.agents WHERE id=? AND ${scope(p)} RETURNING id`,trigger,input,timestamp(),id(agent),...params(p));
        return r?id(r.id):undefined;
      })(),true);
    },
    progress(p:number|null,run:number,column:keyof typeof progressColumns,value:string){
      if(!Object.hasOwn(progressColumns,column)) throw Error("Unknown progress field");
      return exec(changed(sql(`UPDATE @.agent_runs SET ${progressColumns[column]}=? WHERE id=? AND status='running' AND agent_id IN (SELECT id FROM @.agents WHERE ${scope(p)}) RETURNING id`,value,id(run),...params(p))),true);
    },
    finish(p:number|null,run:number,status:"done"|"failed",result:string|null,jira:string|null,pr:string|null,candidate?:Candidate){
      return exec((function*():Steps<boolean>{
        const [saved]=yield sql(`UPDATE @.agent_runs SET status=?,finished_at=?,result=?,jira_ref=?,pr_ref=?
          WHERE id=? AND status='running' AND agent_id IN (SELECT id FROM @.agents WHERE ${scope(p)}) RETURNING id`,
          status,timestamp(),result,jira,pr,id(run),...params(p));
        if(!saved){
          if(pg) yield sql(`UPDATE @.agent_runs SET status='cancelled',finished_at=?,jira_ref=?,pr_ref=?
            WHERE id=? AND status='cancelling' AND agent_id IN (SELECT id FROM @.agents WHERE ${scope(p)})`,
            timestamp(),jira,pr,id(run),...params(p));
          return false;
        }
        if(candidate && p!==null && status==="done") yield* addOutcome(p,run,candidate);
        return true;
      })(),true);
    },
    // Claimed before posting, so two people pressing the button post once.
    claimPost:(p:number,agent:number,run:number,column:"pr_ref"|"jira_ref",ref:string)=>exec(changed(sql(`UPDATE @.agent_runs SET ${column}=?
      WHERE id=? AND agent_id=? AND status='done' AND pr_ref IS NULL AND jira_ref IS NULL
      AND agent_id IN (SELECT id FROM @.agents WHERE project_id=?) RETURNING id`,ref,id(run),id(agent),id(p))),true),
    releasePost:(p:number,agent:number,run:number)=>exec(changed(sql(`UPDATE @.agent_runs SET pr_ref=NULL,jira_ref=NULL
      WHERE id=? AND agent_id=? AND agent_id IN (SELECT id FROM @.agents WHERE project_id=?) RETURNING id`,id(run),id(agent),id(p))),true),
    record(team:number,project:number,m:Metric){
      return exec(changed(sql(`INSERT INTO @.ai_usage(team_id,project_id,provider,model,operation,status,attempts,
        input_tokens,output_tokens,total_tokens,first_text_ms,duration_ms,cost_usd,cost_source)
        SELECT team_id,id,?,?,?,?,?,?,?,?,?,?,?,? FROM @.projects WHERE team_id=? AND id=? RETURNING id`,
        m.provider,m.model,m.operation,m.status,m.attempts,m.input_tokens,m.output_tokens,m.total_tokens,
        m.first_text_ms,m.duration_ms,m.cost_usd,m.cost_source,id(team),id(project))),true);
    },
    usage(p:number){
      return exec((function*():Steps<(Metric & {id:number})[]>{
        const records=yield sql("SELECT * FROM @.ai_usage WHERE project_id=? ORDER BY id",id(p));
        for(const r of records) for(const key of ["attempts","input_tokens","output_tokens","total_tokens"]){
          if(r[key]!=null) r[key]=Number(r[key]);
        }
        return records as unknown as (Metric & {id:number})[];
      })());
    },
  };
}
