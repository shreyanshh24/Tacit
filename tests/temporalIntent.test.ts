import assert from "node:assert/strict";
import { test } from "node:test";
import { classifyTemporalIntent } from "../lib/chatRouter";

test("temporal intent is classified from cue words, why taking precedence", () => {
  assert.equal(classifyTemporalIntent("what is the current payment retry policy?"), "current");
  assert.equal(classifyTemporalIntent("what's the latest on retries?"), "current");
  assert.equal(classifyTemporalIntent("what was the previous retry policy?"), "historical");
  assert.equal(classifyTemporalIntent("what did we originally decide about retries?"), "historical");
  assert.equal(classifyTemporalIntent("why did we change the retry policy?"), "why");
  assert.equal(classifyTemporalIntent("what prompted the retry change?"), "why");
  assert.equal(classifyTemporalIntent("what is our payment retry policy?"), "unspecified");
  // A mixed question that asks why about the current rule is still a "why".
  assert.equal(classifyTemporalIntent("why is the current policy different?"), "why");
});
