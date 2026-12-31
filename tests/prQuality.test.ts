import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ResultView } from "../components/agentUi";
import assert from "node:assert/strict";
import { after, beforeEach, mock, test } from "node:test";
import { openSqliteFixture } from "./sqliteFixture";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const {db,close}=openSqliteFixture();
after(close);
process.env.TACIT_SOURCE_REPOSITORIES='{"1":"org/docs"}';
db.exec(`INSERT INTO projects(id,team_id,name) VALUES(1,1,'Docs');
  INSERT INTO agents(id,project_id,type,name,config) VALUES(1,1,'pr_quality','Review','{"repo":"org/docs","prNumber":9}')`);
const metadata={number:9,state:"open",head:{sha:"a".repeat(40)},base:{sha:"b".repeat(40)}};
let current=metadata, changed=false, diff="", answer:unknown;
const posts:string[]=[], inputs:string[]=[];
let checkout="", cliCalls=0;
const reviewPrompts:string[]=[];
mock.module("../lib/agents/provider",{namedExports:{
  runAgentProvider:async(prompt:string,cwd:string)=>{
    cliCalls++;
    reviewPrompts.push(prompt);
    assert.match(prompt,/Example note/);
    assert.notEqual(cwd,checkout);
    if(prompt.includes('"failed":1')) return JSON.stringify({
      summary:"Boundary assertion failed.",suggestions:[],verification:"Check the ticket."
    });
    if(changed) current={...metadata,head:{sha:"c".repeat(40)}};
    return JSON.stringify(answer);
  }
}});
mock.module("../lib/github",{namedExports:{
  validateRepository:async (repo:string)=>assert.equal(repo,"org/docs"),
  qualityPR:async (n:number,repo:string)=>{
    assert.equal(n,9);assert.equal(repo,"org/docs");
    return current;
  },
  getPRDiff:async (n:number,repo:string)=>{
    assert.equal(n,9);assert.equal(repo,"org/docs");return diff;
  },
  prComment:async (n:number,body:string,repo:string)=>{
    assert.equal(n,9);assert.equal(repo,"org/docs");posts.push(body);
  },
  listOpenPRs:async()=>[],listBranches:async()=>[],listRepoFiles:async()=>[],getFileContent:async()=>null,
  prepareQualityWorkdir:async(n:number,repo:string,sha:string)=>{
    assert.deepEqual([n,repo,sha],[9,"org/docs",metadata.head.sha]);
    checkout=mkdtempSync(join(process.cwd(),"pr-"));
    writeFileSync(join(checkout,"fee.test.cjs"),`const test=require('node:test');
      test('fee',()=>{if(process.env.GITHUB_TOKEN)throw Error('credential leaked')});
      test('boundary',()=>{throw Error('private stack')});`);
    writeFileSync(join(checkout,"other.test.cjs"),"throw Error('unrelated')");
    return checkout;
  },
  prepareWorkdir:async()=>assert.fail("No clone expected"),cleanupWorkdir:(dir:string)=>rmSync(dir,{recursive:true,force:true})
}});
mock.module("../lib/gemini",{namedExports:{
  generateJSON:async (prompt:string)=>{
    inputs.push(prompt);
    if(changed) current={...metadata,head:{sha:"c".repeat(40)}};
    if(answer instanceof Error) throw answer;
    return answer;
  },
  friendlyGeminiError:()=> "Gemini unavailable",streamText:async()=>{}
}});
beforeEach(()=>{
  delete process.env.AGENT_PROVIDER;
  delete process.env.TACIT_TRUSTED_PR;
  delete process.env.TACIT_QUALITY_RUNTIME;
  checkout="";cliCalls=0;reviewPrompts.length=0;
  posts.length=inputs.length=0; current=metadata;changed=false;
  answer={summary:"Explains setup.",suggestions:["Clarify the expected result."],verification:"Read the steps."};
  diff="diff --git a/intro.md b/intro.md\n+Example note";
});
function localReview(){
    process.env.TACIT_QUALITY_RUNTIME="local";
  process.env.AGENT_PROVIDER="antigravity";
  process.env.TACIT_TRUSTED_PR="org/docs@"+metadata.head.sha;
  answer={summary:"Inspect the fee.",suggestions:[],verification:"Check zero.",testFiles:["fee.test.cjs"]};
}
test("Antigravity selects only tracked candidates and the actual local failure reaches GitHub",async()=>{
  localReview();
  const row=await run();
  assert.equal(row.status,"done",row.log);
  const html = renderToStaticMarkup(createElement(ResultView, { res: JSON.parse(row.result) }));
  assert.match(html, /Local tests · node --test · 1 passed, 1 failed/);
  assert.match(html, /fee.test.cjs/);
  assert.equal(cliCalls,2);
  assert.match(reviewPrompts[1],/boundary/);
  assert.doesNotMatch(reviewPrompts[1],/private stack/);
  assert.match(posts[0],/Boundary assertion failed/);
  assert.equal(inputs.length,0);
  assert.match(posts[0],/1 passed, 1 failed/);
  assert.match(posts[0],/fee.test.cjs/);
  assert.doesNotMatch(posts[0],/private stack|unrelated|Gemini/);
  assert.ok(checkout && !existsSync(checkout));
});
test("wrong trust pin permits only Antigravity diff review",async()=>{
  localReview();
  process.env.TACIT_TRUSTED_PR="elsewhere/docs@"+metadata.head.sha;
  await run();
  assert.equal(checkout,"");
  assert.match(posts[0],/Antigravity/);
  assert.match(posts[0],/No tests were executed/);
});
test("a mistyped provider never sends a diff to Gemini",async()=>{
  process.env.AGENT_PROVIDER="antigravty";
  assert.equal((await run()).status,"failed");
  assert.deepEqual(inputs,[]);
  assert.deepEqual(posts,[]);
});
test("a trusted PR with no relevant selection does not claim a pass",async()=>{
  localReview();
  answer={summary:"Docs only",verification:"Read it.",suggestions:[],testFiles:[]};
  assert.equal((await run()).status,"done");
  assert.match(posts[0],/No relevant tests selected/);
  assert.ok(!existsSync(checkout));
});
test("invalid selections and stale PRs never post and always clean up",async()=>{
  localReview();
  answer={...answer as object,testFiles:["../outside.test.js"]};
  assert.equal((await run()).status,"failed");
  assert.ok(checkout && !existsSync(checkout));
  localReview();changed=true;
  assert.equal((await run()).status,"failed");
  assert.deepEqual(posts,[]);
  assert.ok(!existsSync(checkout));
});
async function run() {
  const {runAgent}=await import("../lib/agents/runner");
  const id=await runAgent(1);
  return db.prepare("SELECT status,pr_ref,log,result FROM agent_runs WHERE id=?").get(id) as Record<string,string>;
}
test("manual quality review posts only the validated Gemini review to the configured PR",async()=>{
  const row=await run();
  assert.equal(row.status,"done",row.log);
  assert.equal(row.pr_ref,"9");
  assert.equal(inputs.length,1);
  assert.match(inputs[0],/Example note/);
  assert.equal(posts.length,1);
  assert.match(posts[0],/Clarify the expected result/);
  assert.match(posts[0],/Gemini/);
});
test("closed PRs, oversized diffs and a changed repository stop before Gemini",async()=>{
  current={...metadata,state:"closed"};
  assert.match((await run()).log,/open pull request/i);
  current=metadata; diff="x".repeat(100001);
  assert.match((await run()).log,/too large/i);
  process.env.TACIT_SOURCE_REPOSITORIES='{"1":"org/other"}';
  try { assert.equal((await run()).status,"failed"); }
  finally {process.env.TACIT_SOURCE_REPOSITORIES='{"1":"org/docs"}';}
  assert.deepEqual(inputs,[]); assert.deepEqual(posts,[]);
});
test("malformed output, model errors and outdated reviews never publish",async()=>{
  for(const bad of [{summary:"Incomplete"},new Error("sensitive diagnostic")]){
    answer=bad;
    const row=await run();
    assert.equal(row.status,"failed");
    assert.doesNotMatch(row.log+row.result,/sensitive diagnostic/);
  }
  answer={summary:"Ok",suggestions:[],verification:"Read it."};
  changed=true;
  assert.match((await run()).log,/changed/i);
  assert.equal(inputs.length,3);
  assert.deepEqual(posts,[]);
});
