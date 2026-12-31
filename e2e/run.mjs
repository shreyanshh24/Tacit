import { spawn, execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync,cpSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { once } from "node:events";
import assert from "node:assert/strict";
import {setTimeout as delay} from "node:timers/promises";

// Build a clean copy so neither next build nor the scheduler touches local data.
const token = randomBytes(32).toString("hex");
const env = { NODE_ENV: "production", NEXT_TELEMETRY_DISABLED: "1",
  GOOGLE_CLIENT_ID: "browser-fixture", TEST_SESSION: token };
for (const [key,value] of Object.entries(process.env)) {
  if (/^(path|systemroot|windir|comspec|temp|tmp|tmpdir|home|userprofile|appdata|localappdata|pathext)$/i.test(key)) env[key] = value;
}

const next = resolve("node_modules/next/dist/bin/next");
const vectorChat=process.argv.includes("--vector-chat");
const postgres=process.argv.includes("--postgres")||vectorChat;
let instance;
const live = process.argv.includes("--live-chat")||vectorChat;
const reverse=vectorChat && process.argv[3]==="--reverse";
if(postgres && process.argv.length!==(reverse?4:3)) throw Error("Run PostgreSQL rehearsal separately");
const model = {};
if (live) {
  const { parse } = await import("dotenv");
  const { readFileSync } = await import("node:fs");
  const config = parse(readFileSync(".env.local"));
  model.GOOGLE_API_KEY = process.env.GOOGLE_API_KEY || config.GOOGLE_API_KEY;
  if (!model.GOOGLE_API_KEY) throw Error("Gemini key required");
  model.GEMINI_MODEL = config.GEMINI_MODEL || "gemini-3.1-flash-lite";
  model.LLM_PROVIDER = "gemini";
  model.LLM_PRICES_USD_PER_MILLION = process.env.LLM_PRICES_USD_PER_MILLION || config.LLM_PRICES_USD_PER_MILLION || "{}";
  if (process.argv.includes("--verify-usage")) {
    const prices = JSON.parse(model.LLM_PRICES_USD_PER_MILLION || "{}");
    if (!prices["gemini:"+model.GEMINI_MODEL]) throw Error("Evaluation server missing model pricing");
    env.EVAL_USAGE = "1";
  }
  env.EVAL_CHAT = "1";
  env.EVAL_CASES = process.argv.find(a => a.startsWith("--cases="))?.slice(8) ?? "";
  if(vectorChat) env.EVAL_CASES="current-policy,sibling-project,quarantine,two-sources,inclusive-boundary";
  console.log("Synthetic Chat evaluation", model.GEMINI_MODEL);
}
const dir = mkdtempSync(join(tmpdir(), "tacit-browser-"));
const options = {cwd:dir, env, stdio:"inherit"};
let server,worker;
async function stop() {
  if (server && server.exitCode === null && server.signalCode === null) {
    const closed = once(server,"exit");
    server.kill();
    await closed;
  }
  server = undefined;
}
async function startServer(workers) {
  const socket = createServer();
  socket.listen(0,"127.0.0.1");
  await once(socket,"listening");
  const {port} = socket.address();
  await new Promise(done=>socket.close(done));
  const url = "http://127.0.0.1:"+port;
  server = spawn(process.execPath,[...(live ? ["--require",resolve("e2e/geminiControls.cjs")] : []),next,"start","-H","127.0.0.1","-p",String(port)],{...options,env:{...env,...model,...instance?.config,TACIT_RETRIEVAL_WORKERS:workers}});
  for (let i=0;i<100;i++) {
    if (server.exitCode !== null || i===99) throw new Error("Test server failed to start");
    if (await fetch(url).then(r=>r.ok).catch(()=>false)) break;
    await new Promise(done=>setTimeout(done,200));
  }
  return url;
}
async function restartProbe(url){
  const headers={cookie:"tacit_session="+await instance.siblingSession()};
  const action=(base,runId,action,auth=headers,confirmed=false)=>fetch(base+"/api/agents/queue",{
    method:"POST",headers:{...auth,"Content-Type":"application/json"},body:JSON.stringify({runId,action,confirmed})});
  const sibling={cookie:"tacit_session="+token};
  const pending=await (await fetch(url+"/api/agents/2/run",{method:"POST",headers})).json();
  assert.equal((await action(url,pending.runId,"cancel",sibling)).status,409);
  assert.equal((await action(url,pending.runId,"cancel")).status,200);
  const offline=await (await fetch(url+"/api/agents/queue",{headers})).json();
  assert.equal(offline.online,0);
  assert.equal(offline.runs[0].status,"cancelled");
  const post=await fetch(url+"/api/agents/2/run",{method:"POST",headers});
  assert.equal(post.status,200);
  const {runId}=await post.json();
  const status=async db=>(await db.query("SELECT status FROM tacit_full.agent_runs WHERE id=$1",[runId])).rows[0].status;
  await delay(2200);
  await instance.compare(async db=>assert.equal(await status(db),"queued","web server consumed a queued job"));
  cpSync("scripts/agent-worker.ts",join(dir,"scripts/agent-worker.ts"));
  cpSync("scripts/primary-service.mjs",join(dir,"scripts/primary-service.mjs"));
  await instance.pauseRepositoryLookup(async db=>{
    worker=spawn(process.execPath,["--import","tsx","scripts/primary-service.mjs","worker"],{...options,env:{...env,...instance.config}});
    for(let i=0;i<100 && worker.exitCode===null && await status(db)==="queued";i++) await delay(100);
    assert.equal(await status(db),"running");
    await stop();
    assert.equal(worker.exitCode,null);
    assert.equal(await status(db),"running");
  });
  for(let i=0;i<80 && await instance.compare(status)==="running";i++) await delay(100);
  assert.equal(await instance.compare(status),"failed");
  const restarted=await startServer("0");
  const response=await fetch(restarted+"/api/agents/2/runs/"+runId,{headers});
  const {run}=await response.json();
  assert.equal(run.id,runId);
  assert.match(run.log,/No GitHub repository assigned/);
  assert.equal((await action(restarted,runId,"retry")).status,400);
  assert.equal((await action(restarted,runId,"retry",sibling,true)).status,409);
  const again=await action(restarted,runId,"retry",headers,true);
  assert.equal(again.status,200);
  const retried=(await again.json()).runId;
  assert.notEqual(retried,runId);
  const online=await (await fetch(restarted+"/api/agents/queue",{headers})).json();
  assert.equal(online.online,1);
  assert.equal(Number(online.runs.find(r=>r.id===retried).parent_id),runId);
  assert.equal(worker.exitCode,null);
  console.log("Worker finished a guarded run while Next.js was offline. Restart loaded the same run.");
  return restarted;
}
async function runMode(workers) {
  let url=await startServer(workers);
  if(postgres&&!vectorChat) url=await restartProbe(url);
  if (env.EVAL_USAGE) env.EVAL_DB = join(dir,"data","tacit.db");
  const tests = spawn(process.execPath,[resolve("node_modules/@playwright/test/cli.js"),"test",
    "--config=e2e/playwright.config.ts",...(live ? ["liveChat.spec.ts"] : postgres ? ["stability.spec.ts","teamAccess.spec.ts"] : process.argv.slice(2))],{
    stdio:"inherit",env:{...env, EVAL_WORKERS:workers, TEST_URL:url, CI:process.env.CI}
  });
  return (await once(tests,"exit"))[0] ?? 1;
}
try {
  for (const file of ["app","lib","components","public","instrumentation.ts","next.config.ts",
    "postcss.config.mjs","package.json","tsconfig.json"]) {
    cpSync(file,join(dir,file),{recursive:true});
  }
  symlinkSync(resolve("node_modules"),join(dir,"node_modules"),"junction");
  execFileSync(process.execPath,[next,"build","--webpack"],options);
  if(postgres){
    const {startPostgres}=await import("./postgres.mjs");
    instance=await startPostgres(token,undefined,{vector:vectorChat});
    if(vectorChat) await (await import("./vectorChat.mjs")).seedVectorChat(instance.config);
  }else execFileSync(process.execPath,["--import","tsx",resolve("e2e/seed.mjs")],options);
  const modes = process.argv.includes("--workers-only") ? ["1"] : ["0","1"];
  const rankings=reverse?["exact","node"]:["node","exact"];
  for (const workers of vectorChat ? rankings : live ? modes : ["0"]) {
    if(vectorChat) {
      env.TACIT_VECTOR_SEARCH=workers;
      console.log("Ranking mode",workers);
    }
    const status = await runMode(vectorChat?"0":workers);
    await stop();
    if(vectorChat) await instance.compare(async db=>{
      console.log("Stream durations in ms",(await db.query("SELECT duration_ms,status FROM tacit_full.ai_usage WHERE operation='stream' ORDER BY id DESC LIMIT 5")).rows.reverse());
    });
    if (status !== 0) process.exitCode = status;
  }
  if(instance){
    if(existsSync(join(dir,"data","tacit.db"))) throw Error("Unexpected SQLite database");
    if(!process.exitCode && !vectorChat) await instance.verify();
  }
} finally {
  try{
    await stop();
    if(worker && worker.exitCode===null && worker.signalCode===null){
      const closed=once(worker,"exit");
      worker.kill();
      await closed;
    }
  }finally{await instance?.stop();}
  rmSync(dir,{recursive:true,force:true,maxRetries:5});
}
