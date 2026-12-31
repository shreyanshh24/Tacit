import assert from "node:assert/strict";
import { after, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { openSqliteFixture } from "./sqliteFixture";

process.env.GOOGLE_API_KEY = "fixture";
process.env.LLM_PROVIDER = "gemini";
const {db, close} = openSqliteFixture();
db.exec("INSERT INTO teams(id,name) VALUES(1,'A'); INSERT INTO members(id,team_id,name) VALUES(1,1,'Test'); INSERT INTO projects(id,team_id,name) VALUES(1,1,'Test')");
after(close);

const unavailable = () => new Response(JSON.stringify({error:{message:"temporary outage"}}), {status:503});
const candidates = (text:string) => ({candidates:[{content:{role:"model",parts:[{text}]}}]});

test("Gemini stream retries HTTP 503 twice and emits the recovered answer once", async t => {
  const {streamText} = await import("../lib/gemini");
  let calls = 0;
  t.mock.method(globalThis,"fetch",async () => ++calls < 3 ? unavailable() :
    new Response("data: "+JSON.stringify(candidates("Recovered"))+"\n\n"));
  const output = [];
  for await (const text of streamText("question")) output.push(text);
  assert.deepEqual(output,["Recovered"]);
  assert.equal(calls,3);
});

test("structured Gemini calls recover from 503 but never retry quota or authentication errors", async t => {
  const {generateJSON} = await import("../lib/gemini");
  let status = 503, calls = 0;
  t.mock.method(globalThis,"fetch",async () => ++calls === 1
    ? new Response("{}",{status}) : Response.json(candidates('{"mode":"memory"}')));
  assert.deepEqual(await generateJSON("classify"),{mode:"memory"});
  assert.equal(calls,2);
  for (status of [429,403,400,500]) {
    calls = 0;
    await assert.rejects(generateJSON("classify"));
    assert.equal(calls,1);
  }
});

test("exhausted retries give a short recoverable message without SDK details", async t => {
  const {streamText,friendlyGeminiError} = await import("../lib/gemini");
  const fetch = t.mock.method(globalThis,"fetch",async () => unavailable());
  await assert.rejects(streamText("question").next(), err =>
    /^Gemini is temporarily unavailable.*try again/i.test(friendlyGeminiError(err)));
  assert.equal(fetch.mock.callCount(),3);
});

test("no second attempt when the response budget cannot cover backoff", async t => {
  const {generateJSON} = await import("../lib/gemini");
  const fetch = t.mock.method(globalThis,"fetch",async () => unavailable());
  await assert.rejects(generateJSON("route",undefined,50),/timed out/i);
  assert.equal(fetch.mock.callCount(),1);
});

test("a 503 after visible text never restarts the answer", async t => {
  const {model,streamText} = await import("../lib/gemini");
  const starts = t.mock.method(model,"startChat",() => ({
    sendMessageStream: async () => ({stream:(async function* () {
      yield {text:()=> "partial"};
      throw Object.assign(new Error("interrupted"),{status:503});
    })()})
  }));
  const stream = streamText("question");
  assert.equal((await stream.next()).value,"partial");
  await assert.rejects(stream.next(),/interrupted/);
  assert.equal(starts.mock.callCount(),1);
});

test("deadline ends a stalled stream even when the SDK ignores cancellation", async t => {
  const {model,streamText} = await import("../lib/gemini");
  t.mock.method(model,"startChat",() => ({
    sendMessageStream: async () => ({stream:(async function* () {
      await delay(150);
      yield {text:()=> "late"};
    })()})
  }));
  await assert.rejects(streamText("question",undefined,25).next(),/timed out/i);
});

test("time spent routing is deducted before generation and an expired turn is persisted as an error", async t => {
  const {startChatTurn} = await import("../lib/chatRunner");
  const now = performance.now.bind(performance);
  let elapsed = 0;
  t.mock.method(performance,"now",() => now()+elapsed);
  const fetch = t.mock.method(globalThis,"fetch",async () => {
    elapsed = 30_001;
    return Response.json(candidates('{"mode":"smalltalk"}'));
  });
  const turn = await startChatTurn({conversationId:null,message:"hello there",
    session:{teamId:1,memberId:1,projectId:1}});
  const read = db.prepare("SELECT status,content FROM chat_messages WHERE id=?");
  for(let i=0;i<100;i++){
    const row = read.get(turn.assistantMessageId) as {status:string; content:string};
    if(row.status!=="streaming"){
      assert.equal(fetch.mock.callCount(),1);
      assert.equal(row.status,"error");
      assert.match(row.content,/timed out/i);
      return;
    }
    await delay(10);
  }
  assert.fail("turn stuck streaming");
});

test("a slow first attempt spends the budget available to subsequent attempts", async t => {
  const {model,streamText} = await import("../lib/gemini");
  let clock = 0;
  t.mock.method(performance, "now", () => clock);
  let calls = 0;
  t.mock.method(model, "startChat", () => ({
    sendMessageStream: async () => {
      if (++calls === 1) {
        clock = 900;
        throw Object.assign(new Error("temporary"), {status:503});
      }
      clock = 1600;
      return {stream:(async function* () { yield {text:()=> "too late"}; })()};
    }
  }));
  await assert.rejects(streamText("question",undefined,1500).next(), /timed out/);
  assert.equal(calls,2);
});

test("evaluation reports actual attempts without sending prompt contents to logs", async t => {
  const {streamText} = await import("../lib/gemini");
  const log = t.mock.method(console,"info", () => {});
  let calls = 0;
  t.mock.method(globalThis,"fetch",async () => ++calls === 1 ? unavailable() :
    new Response("data: "+JSON.stringify(candidates("Recovered"))+"\n\n"));
  process.env.EVAL_CHAT = "1";
  try {
    for await (const text of streamText("private question")) assert.equal(text,"Recovered");
    assert.deepEqual(log.mock.calls.map(c => c.arguments),[
      ["[tacit] Gemini attempt",1], ["[tacit] Gemini attempt",2]
    ]);
  } finally { delete process.env.EVAL_CHAT; }
});
