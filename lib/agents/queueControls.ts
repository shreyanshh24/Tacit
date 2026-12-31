import {id,type PgExecutor} from "../database";
import type {Transaction} from "../sqlDriver";
import {timestamp} from "../operationDriver";
import type {Job} from "./queue";
import {failureReason,triggerLabel} from "../agentDisplay";

export function controls(db:PgExecutor,transaction:Transaction){
  return {
    async cancel(project:number,run:number){
      const {rows}=await db.query(`UPDATE tacit_full.agent_runs r
        SET status=CASE WHEN r.status='queued' THEN 'cancelled' ELSE 'cancelling' END,
            finished_at=CASE WHEN r.status='queued' THEN $3 ELSE NULL END
        FROM tacit_full.agent_jobs j JOIN tacit_full.agents a ON a.id=j.agent_id AND a.project_id=j.project_id
        WHERE j.project_id=$1 AND j.run_id=$2 AND r.id=j.run_id AND r.agent_id=j.agent_id
          AND r.status IN ('queued','running') RETURNING r.id`,[id(project),id(run),timestamp()]);
      return rows.length===1;
    },
    async checkpoint(job:Job){
      const {rows}=await db.query(`SELECT 1 FROM tacit_full.agent_jobs j JOIN tacit_full.agent_runs r
        ON r.id=j.run_id AND r.agent_id=j.agent_id WHERE j.run_id=$1 AND j.token=$2
        AND j.project_id=$3 AND j.agent_id=$4 AND j.lease_until>clock_timestamp() AND r.status='running'`,
        [job.run,job.token,job.project,job.agent]);
      if(!rows.length) throw Error("Run cancelled or worker lease lost");
    },
    retry(project:number,run:number,repo:string|null){
      return transaction(async client=>{
        const {rows:[old]}=await client.query(`SELECT r.agent_id,r.input,coalesce(link.depth,0) AS depth
          FROM tacit_full.agent_runs r JOIN tacit_full.agents a ON a.id=r.agent_id
          LEFT JOIN tacit_full.agent_retries link ON link.run_id=r.id
          WHERE a.project_id=$1 AND r.id=$2 AND r.status='failed' AND r.input IS NOT NULL
            AND r.github_repo IS NOT DISTINCT FROM $3 FOR UPDATE OF a`,[id(project),id(run),repo]);
        if(!old||Number(old.depth)>=2) return;
        // Recheck after the agent lock so simultaneous requests cannot create siblings.
        const blocked=await client.query(`SELECT 1 FROM tacit_full.agent_retries WHERE parent_id=$1
          UNION ALL SELECT 1 FROM tacit_full.agent_runs WHERE agent_id=$2
          AND status IN ('queued','running','cancelling') LIMIT 1`,[run,old.agent_id]);
        if(blocked.rows.length) return;
        const {rows:[child]}=await client.query(`INSERT INTO tacit_full.agent_runs(agent_id,status,trigger,input,log,github_repo)
          VALUES($1,'queued','manual',$2,'',$3) RETURNING id`,[old.agent_id,old.input,repo]);
        await client.query("INSERT INTO tacit_full.agent_retries(run_id,parent_id,depth) VALUES($1,$2,$3)",
          [child.id,run,Number(old.depth)+1]);
        await client.query("INSERT INTO tacit_full.agent_jobs(run_id,project_id,agent_id,repo) VALUES($1,$2,$3,$4)",
          [child.id,project,old.agent_id,repo]);
        return id(child.id);
      });
    },
    async pulse(worker:string,draining:boolean){
      await db.query(`INSERT INTO tacit_full.agent_workers(worker_id,draining) VALUES($1,$2)
        ON CONFLICT(worker_id) DO UPDATE SET seen_at=now(),draining=excluded.draining`,[worker,draining]);
    },
    async offline(worker:string){
      await db.query("DELETE FROM tacit_full.agent_workers WHERE worker_id=$1 OR seen_at<now()-interval '1 day'",[worker]);
    },
    async monitor(project:number){
      const {rows:[health]}=await db.query(`SELECT
        count(*) FILTER(WHERE recent AND NOT draining)::int AS online,
        count(*) FILTER(WHERE recent AND draining)::int AS draining,
        count(*) FILTER(WHERE NOT recent)::int AS stale,
        max(seen_at) AS last_seen FROM (
          SELECT *,seen_at>now()-interval '35 seconds' AS recent FROM tacit_full.agent_workers
        ) w`,[]);
      const {rows:[counts]}=await db.query(`SELECT count(*) FILTER(WHERE r.status='queued')::int AS queued,
        count(*) FILTER(WHERE r.status IN ('running','cancelling'))::int AS running
        FROM tacit_full.agent_jobs j JOIN tacit_full.agent_runs r ON r.id=j.run_id WHERE j.project_id=$1`,[id(project)]);
      const {rows}=await db.query(`SELECT r.id,a.name,r.agent_id,r.status,j.enqueued_at,j.attempts,
          r.trigger, (r.trigger='schedule' AND a.type='pr_security' AND r.input LIKE '%"prNumber":%') AS legacy_watcher,
          CASE WHEN r.status='failed' THEN right(r.result,1500) END AS failure,
          CASE WHEN r.status='failed' THEN right(r.log,3000) END AS tail,
          l.parent_id,coalesce(l.depth,0) AS depth,
          r.status='failed' AND r.input IS NOT NULL AND coalesce(l.depth,0)<2
            AND NOT EXISTS(SELECT FROM tacit_full.agent_retries WHERE parent_id=r.id)
            AND NOT EXISTS(SELECT FROM tacit_full.agent_runs b WHERE b.agent_id=a.id AND b.status IN ('queued','running','cancelling')) AS retryable
        FROM tacit_full.agent_runs r JOIN tacit_full.agents a ON a.id=r.agent_id
        LEFT JOIN tacit_full.agent_jobs j ON j.run_id=r.id AND j.project_id=a.project_id
        LEFT JOIN tacit_full.agent_retries l ON l.run_id=r.id
        WHERE a.project_id=$1
        ORDER BY (r.status IN ('queued','running','cancelling')) DESC,r.id DESC LIMIT 50`,[id(project)]);
      return {...health,...counts,queued:Number(counts.queued),running:Number(counts.running),runs:rows.map(({failure,tail,trigger,legacy_watcher,...r})=>({
        ...r,id:id(r.id),agent_id:id(r.agent_id),
        origin:triggerLabel(String(trigger),r.parent_id as string|null,legacy_watcher===true),
        reason:r.status==="failed"?failureReason(String(failure??""),String(tail??"")):null,
      }))};
    }
  };
}
