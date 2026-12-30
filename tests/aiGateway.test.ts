import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as llm from "../lib/llm";

test("default is Gemini and unknown provider names fail before sending prompts", () => {
  assert.equal(llm.createGateway().name, "gemini");
  assert.equal(llm.createGateway(" Claude ").name, "claude");
  for (const name of ["gemni","constructor","__proto__"]) {
    assert.throws(() => llm.createGateway(name), /LLM_PROVIDER/);
  }
});

test("a new adapter handles JSON, streaming and errors without changing Chat", async () => {
  const calls: unknown[] = [];
  const gateway = llm.createGateway("fixture", {
    fixture: {
      async generateJSON(prompt, system, options) {
        calls.push([prompt,system,options]);
        return {ok:true};
      },
      async *streamText(prompt, system, options) {
        calls.push([prompt,system,options]);
        yield "one";
        yield "two";
        throw Error("offline");
      },
      friendlyError: () => "fixture unavailable",
    },
  });
  const options = {timeoutMs:150};
  assert.deepEqual(await gateway.generateJSON("json","rules",options), {ok:true});
  const chunks: string[] = [];
  await assert.rejects(async () => {
    for await (const chunk of gateway.streamText("text","policy",options)) chunks.push(chunk);
  }, /offline/);
  assert.deepEqual(chunks, ["one","two"]);
  assert.deepEqual(calls, [["json","rules",options],["text","policy",options]]);
  assert.equal(gateway.friendlyError(Error("offline")), "fixture unavailable");
});

test("memory workflows use the configured gateway for generation and errors", () => {
  for (const file of ["lib/ingest.ts", ...["assumptions","capture/suggest","memory","foresight","decisions"].map(p => "app/api/"+p+"/route.ts")]) {
    assert.doesNotMatch(readFileSync(file,"utf8"), /from ["'][^"']*\/gemini["']/, file);
  }
});
