import assert from "node:assert/strict";
import {execFileSync,fork} from "node:child_process";
import {once} from "node:events";
import {mkdtempSync,writeFileSync,rmSync} from "node:fs";
import {createRequire} from "node:module";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {setTimeout as sleep} from "node:timers/promises";
import {Pool} from "pg";

const require=createRequire(import.meta.url);
const cli=process.platform==="win32"?["wsl.exe","-d","Ubuntu","-u","root","--","docker"]:["docker"];
const docker=(...args)=>execFileSync(cli[0],[...cli.slice(1),...args],{encoding:"utf8",timeout:5000}).trim();

if(process.argv[2]==="--fixture-worker"){
  const [{config,dir}]=await once(process,"message");
  assert.equal(config.database,"tacit_rehearsal");
  const db=new Pool(config);
  const {pinned}=require("../lib/postgresPrimary.ts");
  const {agentQueue}=require("../lib/agents/queue.ts");
  const {workerLoop}=require("../lib/agents/worker.ts");
  const {runQualityTests}=require("../lib/agents/qualityTests.ts");
  const queue=agentQueue(db,pinned(db));
  await workerLoop(queue,async job=>{
    assert.ok(await queue.start(job));
    await runQualityTests(dir,["slow.test.js"]);
  },new AbortController().signal);
}

export async function verifyCrash({config,queue,ops,expire}){
  const dir=mkdtempSync(join(tmpdir(),"tacit-crash-"));
  writeFileSync(join(dir,"slow.test.js"),"setTimeout(()=>{},30000)");
  const run=await queue.enqueue(1,1,"manual","{}",null);
  const child=fork(new URL(import.meta.url),["--fixture-worker"],{env:{...process.env,
    TACIT_QUALITY_RUNTIME:"docker",TACIT_SANDBOX_TIMEOUT_MS:"6000"}});
  const find=()=>docker("ps","-aq","--filter","label=tacit.quality.worker="+child.pid);
  let id;
  try{
    child.send({config,dir});
    const deadline=Date.now()+10000;
    while(Date.now()<deadline && !(id=find())) await sleep(200);
    assert.match(id,/^[0-9a-f]{12}$/,"identify only this worker's sandbox");
    assert.equal(docker("inspect","-f","{{.HostConfig.NetworkMode}}",id),"none");
    assert.equal((await ops.run(1,1,run)).status,"running");
    const exit=once(child,"exit");
    child.kill("SIGKILL");
    await exit;
    await expire(run);
    await queue.recover();
    assert.equal((await ops.run(1,1,run)).status,"failed");
    assert.equal(await queue.claim(),undefined);
    const end=Date.now()+10000;
    while(Date.now()<end && find()) await sleep(300);
    assert.equal(find(),"","orphan must exit without its parent worker");
    const next=await queue.enqueue(1,1,"manual","{}",null);
    const {workerLoop}=require("../lib/agents/worker.ts");
    const stop=new AbortController();
    const restarted=new Pool(config);
    try{
      const {pinned}=require("../lib/postgresPrimary.ts");
      const replacement=require("../lib/agents/queue.ts").agentQueue(restarted,pinned(restarted));
      await workerLoop(replacement,async job=>{
        stop.abort();
        assert.equal(job.run,next);
        assert.ok(await replacement.start(job));
        assert.ok(await ops.finish(1,next,"done","{}",null,null));
      },stop.signal,async()=>{throw Error("Replacement worker did not claim the next job")});
      assert.equal((await ops.run(1,1,next)).status,"done");
    }finally{await restarted.end();}
    console.log("Worker killed mid-test, sandbox removed, interrupted job fenced and next job started");
  }finally{
    if(!child.killed) child.kill("SIGKILL");
    if(id && /^[0-9a-f]{12}$/.test(id) && find()===id) docker("rm","-f",id);
    rmSync(dir,{recursive:true,force:true});
  }
}
