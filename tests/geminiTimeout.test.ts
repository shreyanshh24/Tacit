import assert from "node:assert/strict";
import { test } from "node:test";

test("a stalled Gemini reply aborts and reports a retryable timeout", async t => {
  process.env.LLM_PROVIDER = "gemini";
  process.env.GOOGLE_API_KEY = "fixture";
  const {streamText, friendlyError} = await import("../lib/llm");
  let cancelled = false;
  t.mock.method(globalThis, "fetch", (_url: unknown, init: RequestInit) =>
    new Promise<Response>((_, reject) => {
      if (!init.signal) return reject(new Error("Missing cancellation signal"));
      init.signal.addEventListener("abort", () => {
        cancelled = true;
        reject(new Error("aborted"));
      });
    }));
  await assert.rejects(streamText("hello", undefined, {timeoutMs:25}).next(), error =>
    /timed out.*try again/i.test(friendlyError(error)));
  assert.ok(cancelled);
});

test("Gemini JSON requests honor the routing deadline", async t => {
  process.env.LLM_PROVIDER = "gemini";
  process.env.GOOGLE_API_KEY = "fixture";
  const {generateJSON} = await import("../lib/llm");
  t.mock.method(globalThis, "fetch", (_url: unknown, init: RequestInit) =>
    new Promise<Response>((_, reject) => {
      if (!init.signal) return reject(new Error("Missing routing deadline"));
      init.signal.addEventListener("abort", () => reject(new Error("aborted")));
    }));
  await assert.rejects(generateJSON("route", undefined, {timeoutMs:25}), /timed out/i);
});
