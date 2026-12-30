import assert from "node:assert/strict";
import {randomBytes} from "node:crypto";
import {mkdtempSync,existsSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {createRequire} from "node:module";
import {startPostgres} from "./postgres.mjs";

const require=createRequire(import.meta.url);
const {rehearsal,pinned}=require("../lib/postgresPrimary.ts");
const root=process.cwd();
const token=randomBytes(32).toString("hex");
const instance=await startPostgres(token);
const failures=[];
let pool,dir;
async function check(name,work){
  try{
    await work();
    console.log("PASS",name);
  }catch(error){
    failures.push(name);
    console.error("FAIL",name,error.code??error.name,error.message.split("\n")[0]);
  }
}
try{
  dir=mkdtempSync(join(tmpdir(),"tacit-browser-"));
  process.chdir(dir);
  Object.assign(process.env,instance.config);
  const {workspaceDb,liveDb,operationsDb,decisionDb}=require("../lib/workspaceDb.ts");
  pool=rehearsal();
  const auth=liveDb(),ops=operationsDb(),workspace=workspaceDb();
  const scope={teamId:1,memberId:1,projectId:1};
  const race=(n,fn)=>Promise.all(Array.from({length:n},(_,i)=>fn(i)));
  await check("concurrent first sign-in shares one identity",async()=>{
    const login=await Promise.allSettled(Array.from({length:12},(_,i)=>
      auth.login("same-user","demo@example.invalid","Demo","","session-"+i,100,900)));
    const rejected=login.filter(r=>r.status==="rejected");
    assert.equal(rejected.length,0,rejected.length+" sign-ins failed");
    const sessions=await race(12,i=>auth.session("session-"+i,200));
    assert.ok(sessions.every(s=>s?.memberId>1 && s.memberId===sessions[0].memberId && s.teamId===sessions[0].teamId));
    assert.equal((await pool.query("SELECT count(*) FROM tacit_full.teams")).rows[0].count,"2");
    await auth.issue("","browser","nonce",100);
    assert.equal((await race(12,()=>auth.claim("browser","nonce",101))).filter(Boolean).length,1);
  });
  await check("one scheduled claim and one terminal result",async()=>{
    const agent=await ops.create(1,"tester","Race","{}","0 9 * * *");
    const claim=()=>ops.begin(1,agent.id,"schedule","{}");
    const ids=(await race(12,claim)).filter(Boolean);
    assert.equal(ids.length,1,ids.length+" simultaneous runs started");
    const finished=await race(12,()=>ops.finish(1,ids[0],"done","{}",null,null));
    assert.equal(finished.filter(Boolean).length,1);
    const later=await claim();
    assert.ok(later,"a later scheduled run must still be allowed");
    assert.equal(await ops.finish(1,later,"done","{}",null,null),true);
  });
  await check("concurrent decisions keep one successor",async()=>{
    const {rows:[{id}]}=await pool.query("INSERT INTO tacit_full.decisions(project_id,decision,source_ids) VALUES(1,'Original','[]') RETURNING id");
    const decisions=decisionDb();
    const results=await race(12,i=>decisions.revise(1,1,{id:Number(id),reason:"test",text:"Choice "+i}));
    assert.equal(results.filter(r=>r.status===201).length,1);
    assert.equal(results.filter(r=>r.status===409).length,11);
  });
  await check("parallel Chat writes stay scoped",async()=>{
    const start=performance.now();
    const ids=await race(36,i=>workspace.createConversation({...scope,projectId:i%2+1}));
    assert.equal(new Set(ids).size,36);
    for(const projectId of [1,2]){
      const actual=(await workspace.conversations({...scope,projectId})).filter(r=>r.id!==1);
      assert.deepEqual(new Set(actual.map(r=>r.id)),new Set(ids.filter((_,i)=>i%2+1===projectId)));
    }
    console.log("36 inserts and two reads in",Math.round(performance.now()-start),"ms");
  });
  await check("connection loss rolls back and the same pool recovers",async()=>{
    let reached=false;
    await assert.rejects(pinned(pool)(async client=>{
      await client.query("INSERT INTO tacit_full.teams(name) VALUES('interrupted')");
      const {rows:[{pid}]}=await client.query("SELECT pg_backend_pid() AS pid");
      await instance.interrupt(pid);
      reached=true;
      await client.query("SELECT 1");
    }));
    assert.ok(reached);
    assert.equal((await pool.query("SELECT * FROM tacit_full.teams WHERE name='interrupted'")).rowCount,0);
    await instance.outage(async()=>{
      await assert.rejects(workspace.createConversation(scope),{code:"55000"});
      await assert.rejects(workspace.projects(1),{code:"55000"});
      assert.equal(existsSync("data/tacit.db"),false);
    });
    assert.equal((await workspace.conversations(scope)).length,19);
    assert.ok(await workspace.createConversation(scope));
  });
  await check("backup restores data, sequences and write access",()=>instance.restore());
  assert.equal(existsSync("data/tacit.db"),false);
  if(failures.length) throw Error(failures.join(", "));
}finally{
  process.chdir(root);
  try{await pool?.end();}finally{await instance.stop();}
  if(dir) rmSync(dir,{recursive:true,force:true,maxRetries:5});
}
