import {mkdtempSync,writeFileSync,readFileSync,rmSync,existsSync} from "node:fs";
import {execFileSync} from "node:child_process";
import {join} from "node:path";
import {tmpdir} from "node:os";
import assert from "node:assert/strict";
import {createRequire} from "node:module";
const {runQualityTests}=createRequire(import.meta.url)("../lib/agents/qualityTests.ts");
const dir=mkdtempSync(join(tmpdir(),"tacit-sandbox-"));
try{
  delete process.env.TACIT_QUALITY_RUNTIME;
  process.env.TACIT_CANARY="fixture";
  writeFileSync(join(dir,".env.local"),"fixture");
  writeFileSync(join(dir,"sample.js"),"module.exports=42");
  writeFileSync(join(dir,"check.test.cjs"),`
    const test=require("node:test"),fs=require("node:fs"),assert=require("node:assert/strict");
    test("isolated",()=>{
      assert.equal(process.getuid(),1000);
      assert.equal(process.env.TACIT_CANARY,undefined);
      assert.equal(fs.existsSync(".env.local"),false);
      assert.equal(fs.existsSync("/var/run/docker.sock"),false);
      assert.deepEqual(Object.keys(require("node:os").networkInterfaces()),["lo"]);
      assert.throws(()=>fs.writeFileSync("/home/node/probe","x"));
      assert.equal(require("./sample"),42);
      fs.writeFileSync("sample.js","edited");
    });`);
  const result=await runQualityTests(dir,["check.test.cjs"]);
  assert.equal(result.passed,1);
  assert.equal(readFileSync(join(dir,"sample.js"),"utf8"),"module.exports=42");
  writeFileSync(join(dir,"shipping.js"),"module.exports=amount=>amount>50?0:5");
  writeFileSync(join(dir,"broken.test.cjs"),
    "require('node:test')('exact threshold',()=>require('node:assert/strict').equal(require('./shipping')(50),0))");
  const broken=await runQualityTests(dir,["broken.test.cjs"]);
  assert.equal(broken.failed,1);
  assert.match(broken.failures[0],/exact threshold/);
  assert.equal(readFileSync(join(dir,"shipping.js"),"utf8"),"module.exports=amount=>amount>50?0:5");
  console.log("Verified isolation, checkout preservation and failed test reporting");
  const docker=(...args)=>execFileSync(process.platform==="win32"?"wsl.exe":"docker",
    [...(process.platform==="win32"?["-d","Ubuntu","-u","root","--","docker"]:[]),...args],
    {encoding:"utf8",timeout:10000}).trim();
  const containers=()=>docker("ps","-a","--filter","name=tacit-quality-","--format","{{.Names}}");
  const before=new Set(containers().split("\n"));
  const recover=async()=>{
    assert.deepEqual(containers().split("\n").filter(n=>n&&!before.has(n)),[]);
    assert.equal((await runQualityTests(dir,["check.test.cjs"])).passed,1);
    assert.equal(existsSync(join(dir,"node_modules")),false);
  };
  const probe=source=>{
    writeFileSync(join(dir,"probe.test.cjs"),source);
    return runQualityTests(dir,["probe.test.cjs"]);
  };
  await recover();
  await assert.rejects(probe('process.stdout.write("x".repeat(4500000))'),/Sandbox test output limit/);
  await recover();
  process.env.TACIT_SANDBOX_TIMEOUT_MS="3000";
  try {
    await assert.rejects(probe('setTimeout(()=>{},15000)'),/Sandbox test timed out after 3000 ms/);
  } finally { delete process.env.TACIT_SANDBOX_TIMEOUT_MS; }
  await recover();
  console.log("Verified excessive output, timeout cleanup and fresh runs");
  const limits=await probe(`
    const fs=require("node:fs"),assert=require("node:assert/strict");
    const limit=name=>fs.readFileSync("/sys/fs/cgroup/"+name,"utf8").trim();
    require("node:test")("limits",()=>{
      assert.equal(limit("memory.max"),"536870912");
      assert.equal(limit("memory.swap.max"),"0");
      assert.equal(limit("pids.max"),"64");
      const [quota,period]=limit("cpu.max").split(" ").map(Number);
      assert.equal(quota/period,1);
      assert.match(fs.readFileSync("/proc/self/status","utf8"),/NoNewPrivs:\\s+1/);
      const block=Buffer.alloc(1024*1024,1);
      assert.throws(()=>{for(let i=0;i<100;i++) fs.appendFileSync("/tmp/full",block)}, {code:"ENOSPC"});
    });`);
  assert.equal(limits.passed,1,"Docker cgroup v2 and tmpfs limits");
  await recover();
  console.log("Verified CPU, memory, swap, process and temporary disk limits");
  writeFileSync(join(dir,"package.json"),JSON.stringify({
    name:"sandbox-fixture",version:"1.0.0",devDependencies:{jest:"29.7.0"},
    scripts:{postinstall:"exit 1",test:"exit 1"}
  }));
  execFileSync(process.execPath,[process.env.npm_execpath,"install","--package-lock-only","--ignore-scripts",
    "--no-audit","--no-fund","--registry=https://registry.npmjs.org"],{cwd:dir,timeout:90000});
  writeFileSync(join(dir,".npmrc"),"registry=http://localhost:1/");
  const lockPath=join(dir,"package-lock.json");
  const original=readFileSync(lockPath,"utf8");
  // The installer cannot fill gaps in an incomplete lock using the network.
  writeFileSync(lockPath,JSON.stringify({lockfileVersion:3,packages:{"":{devDependencies:{jest:"29.7.0"}}}}));
  await assert.rejects(runQualityTests(dir,["check.test.cjs"]),/Sandbox install failed\./);
  console.log("Offline npm rejected an incomplete lock");
  const corrupt=JSON.parse(original);
  corrupt.packages["node_modules/jest"].integrity="sha512-"+Buffer.alloc(64).toString("base64");
  writeFileSync(lockPath,JSON.stringify(corrupt));
  await assert.rejects(runQualityTests(dir,["check.test.cjs"]),/integrity mismatch/);
  assert.deepEqual(containers().split("\n").filter(n=>n&&!before.has(n)),[]);
  writeFileSync(lockPath,original);
  console.log("Rejected corrupt package integrity before running tests");
  writeFileSync(join(dir,"selected.test.js"),`
    test("offline",()=>{
      expect(Object.keys(require("node:os").networkInterfaces())).toEqual(["lo"]);
      expect(process.env.TACIT_CANARY).toBeUndefined();
      expect(require("./sample")).toBe(42);
    });
    test("regression",()=>expect(42).toBe(41));`);
  const report=await runQualityTests(dir,["selected.test.js"]);
  assert.equal(report.runner,"Jest");
  assert.equal(report.passed,1);
  assert.equal(report.failed,1);
  assert.match(report.failures[0],/regression/);
  writeFileSync(join(dir,"selected.test.js"),'test("fixed",()=>expect(require("./sample")).toBe(42))');
  const fixed=await runQualityTests(dir,["selected.test.js"]);
  assert.deepEqual(fixed,{runner:"Jest",files:["selected.test.js"],passed:1,failed:0,failures:[]});
  assert.deepEqual(containers().split("\n").filter(n=>n&&!before.has(n)),[]);
  assert.equal(existsSync(join(dir,"node_modules")),false);
  console.log("Verified offline Jest, selected files, pass/fail evidence and no host install");
}finally{rmSync(dir,{recursive:true,force:true,maxRetries:5});}
