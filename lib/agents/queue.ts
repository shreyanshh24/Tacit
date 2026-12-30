import {randomUUID} from "node:crypto";
import {id,type PgExecutor} from "../database";
import type {Transaction} from "../sqlDriver";
import {timestamp} from "../operationDriver";
import {controls} from "./queueControls";

export type Job={run:number;agent:number;project:number;input:string;repo:string|null;token:string};
const lease="clock_timestamp()+interval '90 seconds'";

export function agentQueue(db:PgExecutor,transaction:Transaction){
  return {
    ...controls(db,transaction),
    enqueue(project:number,agent:number,trigger:string,input:string,repo:string|null){
      return transaction(async client=>{
        const owner=await client.query("SELECT id FROM tacit_full.agents WHERE project_id=$1 AND id=$2 FOR UPDATE",[id(project),id(agent)]);
        if(!owner.rows.length) throw Error("Agent unavailable");
        if(trigger!=="manual"){
          const prior=await client.query(`SELECT id FROM tacit_full.agent_runs
            WHERE agent_id=$1 AND trigger IN ('schedule','scan','watcher') AND input=$2 AND status IN ('queued','running','cancelling') LIMIT 1`,[agent,input]);
          if(prior.rows.length) return id(prior.rows[0].id);
        }
        const {rows:[r]}=await client.query(`INSERT INTO tacit_full.agent_runs(agent_id,status,trigger,input,log,github_repo)
          VALUES($1,'queued',$2,$3,'',$4) RETURNING id`,[agent,trigger,input,repo]);
        const run=id(r.id);
        await client.query(`INSERT INTO tacit_full.agent_jobs(run_id,project_id,agent_id,repo)
          VALUES($1,$2,$3,$4)`,[run,project,agent,repo]);
        return run;
      });
    },
    async claim():Promise<Job|undefined>{
      const token=randomUUID();
      // Lock the oldest outstanding run per agent. A locked predecessor
      // still blocks its successors while other agents can progress.
      const {rows:[r]}=await db.query(`WITH candidate AS (
        SELECT j.run_id,r.input FROM tacit_full.agent_jobs j
        JOIN tacit_full.agent_runs r ON r.id=j.run_id AND r.agent_id=j.agent_id
        JOIN tacit_full.agents a ON a.id=j.agent_id AND a.project_id=j.project_id
        WHERE r.status='queued' AND j.attempts<3 AND (j.lease_until IS NULL OR j.lease_until<=now())
          AND NOT EXISTS (SELECT 1 FROM tacit_full.agent_jobs p JOIN tacit_full.agent_runs prev ON prev.id=p.run_id
            WHERE p.agent_id=j.agent_id AND p.run_id<j.run_id AND prev.status IN ('queued','running','cancelling'))
        ORDER BY j.run_id LIMIT 1 FOR UPDATE OF j SKIP LOCKED
      )
      UPDATE tacit_full.agent_jobs j SET token=$1,lease_until=${lease},attempts=j.attempts+1
      FROM candidate c WHERE j.run_id=c.run_id RETURNING j.*,c.input`,[token]);
      if(!r) return;
      return {run:id(r.run_id),agent:id(r.agent_id),project:id(r.project_id),input:String(r.input),
        repo:r.repo===null?null:String(r.repo),token};
    },
    start(job:Job){
      return transaction(async client=>{
        const owned=await client.query(`SELECT 1 FROM tacit_full.agent_jobs WHERE run_id=$1 AND token=$2
          AND project_id=$3 AND agent_id=$4 AND lease_until>clock_timestamp() FOR UPDATE`,[job.run,job.token,job.project,job.agent]);
        if(!owned.rows.length) return false;
        const result=await client.query(`UPDATE tacit_full.agent_runs SET status='running',started_at=$2
          WHERE id=$1 AND status='queued' RETURNING id`,[job.run,timestamp()]);
        return !!result.rows.length;
      });
    },
    async heartbeat(job:Job){
      const result=await db.query(`UPDATE tacit_full.agent_jobs j SET lease_until=${lease}
        FROM tacit_full.agent_runs r WHERE j.run_id=$1 AND j.token=$2 AND j.lease_until>clock_timestamp()
        AND r.id=j.run_id AND r.status IN ('running','cancelling') RETURNING j.run_id`,[job.run,job.token]);
      return !!result.rows.length;
    },
    async recover(){
      // External actions cannot be safely replayed after execution starts.
      await db.query(`WITH expired AS (
        SELECT j.run_id FROM tacit_full.agent_jobs j JOIN tacit_full.agent_runs r ON r.id=j.run_id
        WHERE j.lease_until<=now() AND (r.status IN ('running','cancelling') OR (r.status='queued' AND j.attempts>=3))
        FOR UPDATE OF j SKIP LOCKED
      )
      UPDATE tacit_full.agent_runs r SET status='failed',finished_at=$1,
        result=json_build_object('error',CASE WHEN status IN ('running','cancelling') THEN
          'Worker interrupted. Check external actions before running again.' ELSE 'Worker could not start after three attempts.' END)::text
      FROM expired WHERE r.id=expired.run_id AND r.status IN ('running','queued','cancelling')`,[timestamp()]);
      await db.query(`DELETE FROM tacit_full.agent_jobs j USING tacit_full.agent_runs r
        WHERE r.id=j.run_id AND r.status IN ('done','failed','cancelled')`,[]);
    }
  };
}
