import assert from "node:assert/strict";
import test from "node:test";
import {workerLoop} from "../lib/agents/worker";

test("shutdown drains the current job and never claims a second one",async()=>{
  const stop=new AbortController();
  const events:string[]=[];
  await workerLoop({
    async recover(){events.push("recover");},
    async claim(){events.push("claim");return 1;},
  },async job=>{
    assert.equal(job,1);
    stop.abort();
    await Promise.resolve();
    events.push("finished");
  },stop.signal);
  assert.deepEqual(events,["recover","claim","finished"]);
});

test("shutdown during recovery prevents a fresh claim",async()=>{
  const stop=new AbortController();
  let claimed=false;
  await workerLoop({
    async recover(){stop.abort();},
    async claim(){claimed=true;return undefined;},
  },async()=>{},stop.signal);
  assert.equal(claimed,false);
});

test("a temporary queue outage backs off and resumes polling",async()=>{
  const stop=new AbortController();
  let calls=0;
  const delays:number[]=[];
  await workerLoop({
    async recover(){if(!calls++) throw Error("offline");},
    async claim(){return calls===2?undefined:10;},
  },async()=>stop.abort(),stop.signal,async ms=>{delays.push(ms);});
  assert.deepEqual(delays,[5000,1000]);
});
