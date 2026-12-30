import { after, mock, test } from "node:test";
import assert from "node:assert/strict";
import { openSqliteFixture } from "./sqliteFixture";

const {db,close} = openSqliteFixture();
after(close);
db.exec("INSERT INTO projects(id,team_id,name) VALUES(3,1,'A')");
let projectId=3;
mock.module("../lib/session",{namedExports:{getSession:async()=>({teamId:1,memberId:2,projectId})}});
process.env.GOOGLE_API_KEY="fixture";
process.env.OPENAI_API_KEY="fixture-openai";
process.env.OPENAI_MODEL="fixture-model";
const result = {status:"completed",usage:{input_tokens:11,output_tokens:4,total_tokens:15},
  output:[{type:"message",content:[{type:"output_text",text:'{"ok":true}'}]}]};
const outage = () => new Response("{}",{status:502});
const endpoint = "https://api.openai.com/v1/responses";

test("only explicitly configured Gemini to OpenAI fallback is allowed",async()=>{
  const {createGateway}=await import("../lib/llm");
  for(const name of ["unknown","gemini","claude"]) {
    assert.throws(()=>createGateway("gemini",undefined,name),/fallback/i);
  }
  assert.throws(()=>createGateway("claude",undefined,"openai"),/fallback/i);
});

test("outage switches JSON once, preserves instructions and meters both calls",async t=>{
  const {createGateway}=await import("../lib/llm");
  const g=createGateway("gemini",undefined,"openai");
  let calls=0;
  t.mock.method(globalThis,"fetch",async(url:string,init:RequestInit)=>{
    if(++calls===1) return outage();
    assert.equal(url,endpoint);
    const body=JSON.parse(String(init.body));
    assert.equal(body.model,"fixture-model");
    assert.equal(body.store,false);
    assert.equal(body.input,"project question");
    assert.match(body.instructions,/project rules/);
    assert.equal(body.text.format.type,"json_object");
    return Response.json(result);
  });
  assert.deepEqual(await g.generateJSON("project question","project rules"),{ok:true});
  assert.equal(calls,2);
  assert.deepEqual(db.prepare("SELECT provider,status,total_tokens FROM ai_usage ORDER BY id DESC LIMIT 2").all(),[
    {provider:"openai",status:"success",total_tokens:15},{provider:"gemini",status:"error",total_tokens:null},
  ]);
});

test("disabled fallback, authentication, quota and invalid JSON never send to another host",async t=>{
  const {createGateway}=await import("../lib/llm");
  let status=502, calls=0;
  t.mock.method(globalThis,"fetch",async()=>{
    calls++;
    return status===200 ? Response.json({candidates:[{content:{parts:[{text:"invalid"}]}}]}) :
      new Response("{}",{status});
  });
  await assert.rejects(createGateway().generateJSON("private"));
  for(status of [400,401,403,429,200]) {
    await assert.rejects(createGateway("gemini",undefined,"openai").generateJSON("private"));
  }
  assert.equal(calls,6);
});

test("stream switches before first text and decodes split events and final usage",async t=>{
  const {createGateway}=await import("../lib/llm");
  let calls=0;
  t.mock.method(globalThis,"fetch",async()=>{
    if(++calls===1) return outage();
    const bytes=new TextEncoder().encode([{type:"response.output_text.delta",delta:"Hi 🌍"},
      {type:"response.completed",response:result}].map(e=>"data: "+JSON.stringify(e)+"\r\n\r\n").join(""));
    return new Response(new ReadableStream({start(c){for(const byte of bytes)c.enqueue(Uint8Array.of(byte));c.close();}}));
  });
  let text="";
  for await(const chunk of createGateway("gemini",undefined,"openai").streamText("question"))text+=chunk;
  assert.equal(text,"Hi 🌍");
  assert.equal(calls,2);
  assert.deepEqual(db.prepare("SELECT provider,total_tokens FROM ai_usage ORDER BY id DESC LIMIT 1").get(),
    {provider:"openai",total_tokens:15});
});

test("a partial answer is never replayed and the fallback shares the deadline",async()=>{
  const {createGateway}=await import("../lib/llm");
  let calls=0;
  const adapter={
    async generateJSON(){throw Object.assign(Error("busy"),{status:503});},
    async *streamText(){yield "partial";throw Object.assign(Error("busy"),{status:503});},
    friendlyError:String,
  };
  const g=createGateway("gemini",{gemini:adapter,openai:{...adapter,
    async *streamText(){calls++;yield "wrong";},
    async generateJSON(_p,_s,opts){calls++;return opts.timeoutMs;},
  }},"openai");
  const stream=g.streamText("private");
  assert.equal((await stream.next()).value,"partial");
  await assert.rejects(stream.next(),/busy/);
  assert.equal(calls,0);
  const left=await g.generateJSON<number>("test",undefined,{timeoutMs:500});
  assert.ok(left>0 && left<500);
  assert.equal(calls,1);
});

test("truncated OpenAI stream fails and HTTP errors never expose the body",async t=>{
  const {createGateway}=await import("../lib/llm");
  const g=createGateway("openai");
  t.mock.method(globalThis,"fetch",async()=>new Response('data: {"type":"response.output_text.delta","delta":"start"}\n\n'));
  const stream=g.streamText("private");
  await stream.next();
  await assert.rejects(stream.next(),/incomplete/i);
  t.mock.method(globalThis,"fetch",async()=>new Response("secret",{status:401}));
  await assert.rejects(g.generateJSON("private"),e=>/401/.test(g.friendlyError(e))&&!g.friendlyError(e).includes("secret"));
});

test("a workspace switch during fallback cannot move usage to the next project",async t=>{
  const {createGateway}=await import("../lib/llm");
  t.mock.method(globalThis,"fetch",async(url:string)=>{
    if(url===endpoint) return Response.json(result);
    projectId=99;
    return outage();
  });
  try {
    await createGateway("gemini",undefined,"openai").generateJSON("private");
    assert.deepEqual(db.prepare("SELECT project_id FROM ai_usage ORDER BY id DESC LIMIT 2").pluck().all(),[3,3]);
  } finally { projectId=3; }
});

test("a Gemini stall reserves time for one backup and a stalled backup aborts",async t=>{
  const {createGateway}=await import("../lib/llm");
  // Node's AbortSignal.timeout is unref'd. Stand in for an active HTTP socket.
  const socket = setTimeout(()=>{},2000);
  t.after(()=>clearTimeout(socket));
  let calls=0;
  t.mock.method(globalThis,"fetch",async (_url:unknown, init:RequestInit)=>{
    calls++;
    return new Promise<Response>((_,reject)=>init.signal?.addEventListener("abort",()=>reject(init.signal?.reason)));
  });
  const g=createGateway("gemini",undefined,"openai");
  await assert.rejects(g.generateJSON("question",undefined,{timeoutMs:240}),e=>/OpenAI timed out/.test(g.friendlyError(e)));
  assert.equal(calls,2);
});
