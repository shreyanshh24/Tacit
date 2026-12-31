import assert from "node:assert/strict";
import { test, mock, after } from "node:test";
import { openSqliteFixture } from "./sqliteFixture";

process.env.GOOGLE_API_KEY = "fixture";
process.env.GEMINI_MODEL = "test-model";
process.env.LLM_PRICES_USD_PER_MILLION = '{"gemini:test-model":{"input":2,"output":8}}';
const {db,close} = openSqliteFixture();
after(close);
db.exec("INSERT INTO projects(id,team_id,name) VALUES(8,4,'A'),(9,4,'B')");
let projectId: number | null = 8;
mock.module("../lib/session",{namedExports:{
  getSession: async () => ({teamId:4,projectId,memberId:12}),
}});
const events = () => db.prepare("SELECT * FROM ai_usage ORDER BY id").all() as Record<string,unknown>[];
const reply = (text:string, count:number) => ({
  candidates:[{content:{role:"model",parts:[{text}]}}],
  usageMetadata:{promptTokenCount:100,candidatesTokenCount:count,totalTokenCount:100+count},
});

test("JSON records project, latency and model-specific estimate without storing content",async t=>{
  const {generateJSON} = await import("../lib/llm");
  t.mock.method(globalThis,"fetch",async()=>Response.json(reply('{"secret":true}',25)));
  assert.deepEqual(await generateJSON("private prompt"),{secret:true});
  const [row] = events();
  assert.equal(row.team_id,4);
  assert.equal(row.project_id,8);
  assert.equal(row.model,"test-model");
  assert.equal(row.input_tokens,100);
  assert.equal(row.output_tokens,25);
  assert.equal(row.cost_usd,0.0004);
  assert.equal(row.cost_source,"estimated");
  assert.equal(row.first_text_ms,null);
  assert.ok(Number(row.duration_ms)>=0);
  assert.doesNotMatch(JSON.stringify(row),/private|secret/);
});

test("stream retries once and uses the last cumulative counts exactly once",async t=>{
  const {streamText} = await import("../lib/llm");
  let calls=0;
  t.mock.method(globalThis,"fetch",async()=> ++calls===1 ? new Response("{}",{status:503}) :
    new Response([reply("A",1),reply("B",2)].map(r=>"data: "+JSON.stringify(r)+"\n\n").join("")));
  let text="";
  for await(const chunk of streamText("prompt")) text+=chunk;
  assert.equal(text,"AB");
  const row = events().at(-1)!;
  assert.equal(row.attempts,2);
  assert.equal(row.output_tokens,2);
  assert.equal(row.total_tokens,102);
  assert.ok(typeof row.first_text_ms==="number" && row.first_text_ms<=Number(row.duration_ms));
  assert.equal(events().filter(r=>r.operation==="stream").length,1);
});

test("unknown usage stays null on partial failure and early cancellation",async()=>{
  const {createGateway} = await import("../lib/llm");
  const g=createGateway("stub",{stub:{
    async generateJSON(){return {};},
    async *streamText(){yield "start";throw Error("private failure");},
    friendlyError:String,
  }});
  const failed=g.streamText("private");
  await failed.next();
  await assert.rejects(failed.next(),/private failure/);
  const cancelled=g.streamText("private");
  await cancelled.next();
  await cancelled.return(undefined);
  const rows=events().slice(-2);
  assert.deepEqual(rows.map(r=>r.status),["error","cancelled"]);
  for(const row of rows){
    assert.equal(row.cost_usd,null);
    assert.equal(row.total_tokens,null);
    assert.doesNotMatch(JSON.stringify(row),/private/);
  }
});

test("Claude result counts cached input once and prefers CLI cost",async()=>{
  const {claudeUsage}=await import("../lib/claude");
  assert.deepEqual(claudeUsage({usage:{input_tokens:5,cache_creation_input_tokens:6,
    cache_read_input_tokens:7,output_tokens:8},total_cost_usd:0.003,modelUsage:{sonnet:{}}}),
    {inputTokens:18,outputTokens:8,totalTokens:26,costUsd:0.003,model:"sonnet",cached:true});
});

test("malformed JSON keeps usage but missing pricing never becomes free",async t=>{
  const {generateJSON}=await import("../lib/llm");
  delete process.env.LLM_PRICES_USD_PER_MILLION;
  t.mock.method(globalThis,"fetch",async()=>Response.json(reply("invalid",2)));
  await assert.rejects(generateJSON("prompt"));
  const row=events().at(-1)!;
  assert.equal(row.status,"error");
  assert.equal(row.total_tokens,102);
  assert.equal(row.cost_usd,null);
});

test("concurrent calls retain their starting project and independent usage",async()=>{
  const {createGateway} = await import("../lib/llm");
  const g=createGateway("stub",{stub:{
    async generateJSON(){return {};},
    async *streamText(prompt,system,opts,report){
      yield "first";
      report({totalTokens:Number(prompt),costUsd:0});
    },
    friendlyError:String,
  }});
  const first=g.streamText("13");
  await first.next();
  projectId=9;
  const second=g.streamText("27");
  await second.next();
  await second.next();
  await first.next();
  const rows=events().slice(-2);
  assert.deepEqual(rows.map(r=>[r.project_id,r.total_tokens,r.cost_usd,r.cost_source]),
    [[9,27,0,"reported"],[8,13,0,"reported"]]);
});

test("no project means no SQLite attribution and a logging failure cannot break a response",async t=>{
  const {generateJSON}=await import("../lib/llm");
  const before=events().length;
  projectId=null;
  t.mock.method(globalThis,"fetch",async()=>Response.json(reply("{}",2)));
  assert.deepEqual(await generateJSON("hello"),{});
  assert.equal(events().length,before);
  projectId=8;
  db.exec("DROP TABLE ai_usage");
  assert.deepEqual(await generateJSON("hello"),{});
});
