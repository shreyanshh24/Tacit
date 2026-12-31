import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { streamWithTiming } from "../lib/genTiming";

async function* stream(parts: Array<[string, number]>): AsyncIterable<string> {
  for (const [chunk, wait] of parts) {
    if (wait) await delay(wait);
    yield chunk;
  }
}

test("provider timing isolates TTFT from total, ignoring a leading keep-alive", async () => {
  const seen: string[] = [];
  // empty keep-alive, then first token ~40ms in, then more ~30ms later.
  const timing = await streamWithTiming(
    stream([["", 0], ["Hello", 40], [" world", 30]]),
    (c) => seen.push(c)
  );

  assert.deepEqual(seen, ["", "Hello", " world"], "every chunk is forwarded in order");
  assert.equal(timing.chars, "Hello world".length);
  assert.notEqual(timing.firstTokenMs, null);
  // TTFT is set by the first NON-empty chunk (~40ms), not the leading empty one.
  assert.ok(timing.firstTokenMs! >= 30, `TTFT should reflect the ~40ms wait, got ${timing.firstTokenMs}`);
  // Total covers the whole stream and is at least TTFT plus the second gap.
  assert.ok(timing.totalMs >= timing.firstTokenMs!, "total >= first-token");
  assert.ok(timing.totalMs >= 60, `total should cover both gaps, got ${timing.totalMs}`);
});

test("an empty stream reports no first token", async () => {
  const timing = await streamWithTiming(stream([]), () => {});
  assert.equal(timing.firstTokenMs, null);
  assert.equal(timing.chars, 0);
});
