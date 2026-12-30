import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {randomBytes} from "node:crypto";
import {Pool} from "pg";
import {startPostgres} from "./postgres.mjs";
const require=createRequire(import.meta.url);
const {agentQueue}=require("../lib/agents/queue.ts");
const {pinned}=require("../lib/postgresPrimary.ts");
const {postgresOperations}=require("../lib/operationsStore.ts");
const server=await startPostgres(randomBytes(32).toString("hex"));
const config={user:"tacit_app",host:"127.0.0.1",database:"tacit_rehearsal",
  password:server.config.TACIT_REHEARSAL_PASSWORD,port:Number(server.config.TACIT_REHEARSAL_PORT)};
const db=new Pool(config);
const ops=postgresOperations(db,pinned(db));
const make=()=>agentQueue(db,pinned(db));
const queue=make();
const expire=run=>db.query("UPDATE tacit_full.agent_jobs SET lease_until=now()-interval '1 minute' WHERE run_id=$1",[run]);
try{
  await assert.rejects(queue.enqueue(2,1,"manual","{}",null));
  const schedule=()=>queue.enqueue(1,1,"schedule","{}",null);
  const ids=await Promise.all(Array.from({length:10},schedule));
  assert.equal(new Set(ids).size,1);
  const first=ids[0];
  assert.equal((await ops.run(1,1,first)).status,"queued");
  assert.equal(await ops.remove(1,1),false);
  assert.equal(await ops.running(1),true);
  const next=await queue.enqueue(1,1,"manual",'{"prNumber":2}',"org/repo");
  const other=await queue.enqueue(2,2,"manual","{}",null);
  const claims=(await Promise.all(Array.from({length:10},()=>make().claim()))).filter(Boolean);
  assert.deepEqual(claims.map(c=>c.run).sort(),[first,other].sort());
  const lost=claims.find(c=>c.run===first);
  await expire(first);
  const retry=await make().claim();
  assert.equal(retry.run,first);
  assert.notEqual(lost.token,retry.token);
  assert.equal(await queue.start(lost),false);
  assert.equal(await queue.start(retry),true);
  assert.equal(await queue.start(retry),false);
  assert.equal(await queue.heartbeat(lost),false);
  assert.equal(await queue.heartbeat(retry),true);
  assert.equal(await queue.claim(),undefined);
  await expire(first);
  await queue.recover();
  assert.equal((await ops.run(1,1,first)).status,"failed");
  assert.equal(await ops.finish(1,first,"done",null,null,null),false);
  const job=await make().claim();
  assert.equal(job.run,next);
  assert.equal(job.repo,"org/repo");
  assert.equal(job.input,'{"prNumber":2}');
  assert.equal(await queue.start(job),true);
  assert.equal(await ops.finish(1,next,"done","{}",null,null),true);
  assert.equal(await queue.heartbeat(job),false);
  assert.equal(await ops.running(1),false);
  for(let i=0;i<2;i++){
    await expire(other);
    assert.equal((await make().claim()).run,other);
  }
  await expire(other);
  await queue.recover();
  assert.equal(await queue.claim(),undefined);
  assert.equal((await ops.run(2,2,other)).status,"failed");
  assert.equal((await ops.run(1,1,next)).status,"done");
  const producer=new Pool(config);
  let durable;
  try{
    durable=await agentQueue(producer,pinned(producer)).enqueue(1,1,"manual","{}",null);
  }finally{await producer.end();}
  const worker=new Pool(config);
  try{
    const claimed=await agentQueue(worker,pinned(worker)).claim();
    assert.equal(claimed.run,durable);
  }finally{await worker.end();}
  assert.equal(await queue.claim(),undefined);
  await expire(durable);
  const resumed=await queue.claim();
  assert.equal(resumed.run,durable);
  assert.equal(await queue.start(resumed),true);
  assert.equal(await ops.finish(1,durable,"done","{}",null,null),true);
  await queue.recover();
  assert.equal((await db.query("SELECT count(*) FROM tacit_full.agent_jobs")).rows[0].count,"0");
  console.log("Queue isolation, concurrency, FIFO ordering, lease fencing, recovery and retry limits passed");
}finally{try{await db.end();}finally{await server.stop();}}
