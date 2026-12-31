import {EventEmitter} from "node:events";
import {test} from "node:test";
import assert from "node:assert/strict";
import {existsSync,mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";

test("isolated primary never falls back to SQLite or the verification pool",async()=>{
  const cwd=process.cwd(), dir=mkdtempSync(join(tmpdir(),"tacit-browser-"));
  process.chdir(dir);
  try{
    process.env.TACIT_DB_MODE="postgres-rehearsal";
    delete process.env.TACIT_REHEARSAL_PASSWORD;
    const stores=await import("../lib/workspaceDb");
    for(const open of [stores.workspaceDb,stores.memoryDb,stores.decisionDb,stores.operationsDb,stores.featureDb,stores.liveDb]){
      assert.throws(()=>open(),/Invalid rehearsal configuration/);
    }
    assert.equal(existsSync("data/tacit.db"),false);
  }finally{process.chdir(cwd);rmSync(dir,{recursive:true,force:true,maxRetries:5});}
});

test("a failed write rolls back on the same PostgreSQL client before release",async()=>{
  const {pinned}=await import("../lib/postgresPrimary");
  const events:string[]=[];
  const client={query:async(text:string)=>{events.push(text);return {rows:[]};},release:()=>events.push("release")};
  const run=pinned({connect:async()=>client});
  await assert.rejects(run(async db=>{await db.query("write",[]);throw Error("abort");}),/abort/);
  assert.deepEqual(events,["BEGIN","write","ROLLBACK","release"]);
});

test("agent commands cannot inherit PostgreSQL credentials",async()=>{
  const {childEnvironment}=await import("../lib/childEnvironment");
  process.env.TACIT_REHEARSAL_PASSWORD="test-only";
  try{assert.equal(childEnvironment().TACIT_REHEARSAL_PASSWORD,undefined);}
  finally{delete process.env.TACIT_REHEARSAL_PASSWORD;}
});

test("a disconnected transaction cannot report success or return a dead client",async()=>{
  const {pinned}=await import("../lib/postgresPrimary");
  const events:string[]=[];
  const client=Object.assign(new EventEmitter(),{
    query:async(text:string)=>{events.push(text);return {rows:[]};},
    release:(discard?:boolean)=>events.push(discard?"discard":"reuse")
  });
  const run=pinned({connect:async()=>client});
  await assert.rejects(run(async()=>{
    client.emit("error",new Error("lost connection"));
  }),/lost connection/);
  assert.ok(!events.includes("COMMIT"));
  assert.equal(events.at(-1),"discard");
  assert.equal(client.listenerCount("error"),0);
});
