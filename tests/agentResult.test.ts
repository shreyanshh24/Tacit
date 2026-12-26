import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ResultView } from "../components/agentUi";

function render(tests: unknown) {
  const res = JSON.parse(JSON.stringify({ summary: "Review complete", tests }));
  return renderToStaticMarkup(createElement(ResultView, { res }));
}

test("PR Quality renders structured evidence from saved runs", () => {
  const html = render({ runner: "node --test", files: ["checkout.test.ts"],
    passed: 0, failed: 1, failures: ["boundary < 500"] });
  for (const text of ["node --test", "checkout.test.ts", "0 passed", "1 failed", "boundary &lt; 500"])
    assert.ok(html.includes(text), text);
  assert.match(render({runner:"Jest", files:["a.test.js"], passed:4, failed:0, failures:[]}), /4 passed/);
});

test("legacy text and runs without tests still render", () => {
  assert.match(render("8 tests passed"), /8 tests passed/);
  assert.match(render(undefined), /Review complete/);
});

test("malformed saved evidence cannot break the rest of the review", () => {
  assert.match(render({runner:"Jest", files:[{}], failures:[], passed:1, failed:0}), /Review complete/);
});

import { TestGrid } from "../components/agentUi";
import { AssumptionCards, DecisionCards } from "../components/ChatCards";

for (const [name, result, expected] of [
  ["Security", { severity: {}, findings: [null, { title: "Keep finding", detail: {} }] }, "Keep finding"],
  ["Scrum", { summary: {}, updates: [{ ticketKey: "DEV-5", comment: {} }, null] }, "DEV-5"],
  ["Tester", { verdict: {}, tests: "5 passed", comment: {}, testOutcomeProposed: "false" }, "5 passed"],
] as const) {
  test(name + " keeps valid details alongside malformed fields", () => {
    const html = renderToStaticMarkup(createElement(ResultView, {res: JSON.parse(JSON.stringify(result))}));
    assert.ok(html.includes(expected));
    assert.doesNotMatch(html, /Test report submitted|object Object/);
    assert.match(html, /unavailable/i);
  });
}

test("live test grid handles malformed test rows", () => {
  const html = renderToStaticMarkup(createElement(TestGrid, {
    tests: JSON.parse('[null,{"name":"fee","status":"pass"}]'), running:false,
  }));
  assert.match(html, /fee/);
  assert.match(html, /unavailable/i);
});

test("chat cards tolerate incomplete saved records and invalid lists", () => {
  const decisions = renderToStaticMarkup(createElement(DecisionCards, {
    items: JSON.parse('[null,{"title":"Policy","decision":{},"source_ids":[{}]}]'),
  }));
  assert.match(decisions, /Policy/);
  assert.match(decisions, /unavailable/i);
  const assumptions = renderToStaticMarkup(createElement(AssumptionCards, {
    items: JSON.parse('[{"text":"Flat fee","risk":{}}]'),
  }));
  assert.match(assumptions, /Flat fee/);
  assert.match(renderToStaticMarkup(createElement(AssumptionCards, {items:JSON.parse('{}')})), /unavailable/i);
});
