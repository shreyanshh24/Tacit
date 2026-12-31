import {after} from "next/server";
import {hosted} from "../hosted";
import {pinned,primaryPool} from "../postgresPrimary";
import {agentQueue} from "./queue";
import {executeQueuedJob} from "./runner";

// Vercel's free plan stops a request after 300 seconds. Take no new job late.
const LAST_START_MS=120_000;

/** Work through waiting jobs. The queue hands each job to only one caller. */
export async function drainQueue(execute=executeQueuedJob,now=()=>performance.now()){
  const pool=primaryPool(),queue=agentQueue(pool,pinned(pool)),started=now();
  await queue.recover();
  while(now()-started<LAST_START_MS){
    const job=await queue.claim();
    if(!job) return;
    await execute(job);
  }
}

/** A hosted site has no worker process, so the request that adds a job also runs it. */
export function runHostedJobs(){
  if(hosted()) after(()=>drainQueue().catch(()=>console.warn("[tacit] hosted jobs unavailable")));
}
