import {setTimeout as sleep} from "node:timers/promises";

type Queue<T>={recover():Promise<void>;claim():Promise<T|undefined>};

// A referenced, interruptible timer keeps even an empty worker alive.
// Once a claim is in flight, drain it before closing the pool.
export async function workerLoop<T>(
  queue:Queue<T>,execute:(job:T)=>Promise<void>,stop:AbortSignal,
  wait:(ms:number)=>Promise<void>=ms=>sleep(ms,undefined,{signal:stop})
){
  while(!stop.aborted){
    let delay=1000;
    try{
      await queue.recover();
      if(stop.aborted) break;
      const job=await queue.claim();
      if(job!==undefined){
        await execute(job);
        continue;
      }
    }catch{
      console.error("[tacit] worker operation failed, retrying queue in five seconds");
      delay=5000;
    }
    if(!stop.aborted){
      try{await wait(delay);}catch(error){if(!stop.aborted) throw error;}
    }
  }
}
