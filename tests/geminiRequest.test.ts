import test from "node:test";
import assert from "node:assert/strict";
process.env.GOOGLE_API_KEY = "test";

test("instructions reach Gemini as content, never as plain text", async t => {
  const sent: { systemInstruction?: unknown }[] = [];
  const reply = { candidates: [{ content: { role: "model", parts: [{ text: "{}" }] }, finishReason: "STOP" }] };
  t.mock.method(globalThis, "fetch", async (url: string | URL, init: RequestInit) => {
    sent.push(JSON.parse(String(init.body)));
    return String(url).includes("stream") ? new Response("data: " + JSON.stringify(reply) + "\r\n\r\n") : Response.json(reply);
  });
  const { streamText, generateJSON } = await import("../lib/gemini");
  for await (const chunk of streamText("hi", "Be short.")) assert.equal(chunk, "{}");
  await generateJSON("hi", "Be short.");
  for (const body of sent) assert.deepEqual(body.systemInstruction, { role: "system", parts: [{ text: "Be short." }] });
  assert.equal(sent.length, 2);
  for await (const chunk of streamText("hi")) assert.ok(chunk);
  assert.equal(sent[2].systemInstruction, undefined);
});
