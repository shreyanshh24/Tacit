import {primaryPool,pinned} from "../lib/postgresPrimary";
import {agentQueue} from "../lib/agents/queue";
import {workerLoop} from "../lib/agents/worker";
import {executeQueuedJob} from "../lib/agents/runner";
import {randomUUID} from "node:crypto";

export async function runWorker(){
  const pool=primaryPool();
  const stop=new AbortController();
  const queue=agentQueue(pool,pinned(pool));
  const worker=randomUUID();
  let timer:ReturnType<typeof setInterval>|undefined;
  let pulse=Promise.resolve();
  const report=()=>{
    pulse=pulse.then(()=>queue.pulse(worker,stop.signal.aborted))
      .catch(()=>console.warn("[tacit] worker heartbeat unavailable"));
  };
  const drain=()=>{
    if(!stop.signal.aborted) console.log("[tacit] stopping after current job");
    stop.abort();
    report();
  };
  process.on("SIGINT",drain);
  process.on("SIGTERM",drain);
  try{
    await pool.query("SELECT run_id FROM tacit_full.agent_jobs LIMIT 0");
    await queue.pulse(worker,false);
    timer=setInterval(report,10000);
    console.log("[tacit] independent PostgreSQL agent worker ready");
    await workerLoop(queue,executeQueuedJob,stop.signal);
  }finally{
    process.off("SIGINT",drain);
    process.off("SIGTERM",drain);
    clearInterval(timer);
    await pulse;
    await queue.offline(worker).catch(()=>console.warn("[tacit] worker disconnect unavailable"));
    await pool.end();
  }
}
