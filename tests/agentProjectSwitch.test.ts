import assert from "node:assert/strict";
import { test, mock } from "node:test";
import { setImmediate } from "node:timers/promises";
import React from "react";

/* eslint-disable @typescript-eslint/no-require-imports */
const hooks = require("react");
const navigation = require("next/navigation");

test("project switches remount cached pages while same-project refreshes preserve them", t => {
  let projectId = 100;
  t.mock.method(hooks, "useState", (initial: unknown) => [
    typeof initial === "object" ? { project: { id: projectId }, member: { id: 1 } } : false, () => {},
  ]);
  t.mock.method(hooks, "useEffect", () => {});
  t.mock.method(hooks, "useCallback", (fn: unknown) => fn);
  const { SessionProvider } = require("../components/SessionProvider");
  const render = () => SessionProvider({ children: React.createElement("main") }).key;
  const first = render();
  assert.equal(render(), first);
  projectId = 101;
  assert.notEqual(render(), first);
});

test("an unavailable agent redirects to the active project list without auto-starting", async t => {
  t.mock.method(hooks, "useContext", () => ({ sample: false }));
  const effects: (() => void)[] = [];
  const replace = mock.fn();
  const nav = require.cache[require.resolve("next/navigation")]!;
  nav.exports = { ...navigation, useParams: () => ({ id: "7" }), useRouter: () => ({ replace }),
    useSearchParams: () => new URLSearchParams("run=1") };
  t.after(() => { nav.exports = navigation; });
  t.mock.method(hooks, "useState", (initial: unknown) => [initial, () => {}]);
  t.mock.method(hooks, "useRef", (current: unknown) => ({ current }));
  t.mock.method(hooks, "useEffect", (fn: () => void) => effects.push(fn));
  t.mock.method(hooks, "useCallback", (fn: unknown) => fn);
  const request = t.mock.method(globalThis, "fetch", async () => Response.json({}, { status: 404 }));
  require("../app/agents/[id]/page").default();
  effects[0]();
  await setImmediate();
  assert.equal(request.mock.callCount(), 1);
  assert.deepEqual(replace.mock.calls.map(c => c.arguments), [["/agents"]]);
});

test("a Scrum scan selects a new failed run even when it finishes before polling", async t => {
  t.mock.method(hooks, "useContext", () => ({ sample: false }));
  const nav = require.cache[require.resolve("next/navigation")]!;
  nav.exports = { ...navigation, useParams: () => ({ id: "7" }), useRouter: () => ({}),
    useSearchParams: () => new URLSearchParams() };
  t.after(() => { nav.exports = navigation; });
  const agent = { id: 7, type: "scrum", name: "Standup", config: {} };
  const callbacks: (() => Promise<void>)[] = [];
  const updates: unknown[] = [];
  t.mock.method(hooks, "useState", (initial: unknown) => [initial, (value: unknown) => updates.push(value)]);
  t.mock.method(hooks, "useRef", (current: unknown) => ({ current }));
  t.mock.method(hooks, "useEffect", () => {});
  t.mock.method(hooks, "useCallback", (fn: () => Promise<void>) => { callbacks.push(fn); return fn; });
  t.mock.method(globalThis, "fetch", async (url: string) => Response.json(url.endsWith("/scan")
    ? { queued: 1, files: ["second.txt"] }
    : { agent, runs: [{ id: 9, status: "failed" }, { id: 6, status: "done" }] }));
  require("../app/agents/[id]/page").default();
  const [, scan] = callbacks;
  await scan();
  assert.ok(updates.includes(9), "the latest scan must replace the previous run");
});

test("new tester starts without demo values and cannot submit until configured", t => {
  const nav = require.cache[require.resolve("next/navigation")]!;
  nav.exports = { ...navigation, useRouter: () => ({}) };
  t.after(() => { nav.exports = navigation; });
  t.mock.method(hooks, "useEffect", () => {});
  t.mock.method(hooks, "useCallback", (fn: unknown) => fn);
  t.mock.method(hooks, "useState", (initial: unknown) => [initial === false ? true : initial, () => {}]);
  t.mock.method(hooks, "useContext", () => ({ hosted: false }));
  const page = require("../app/agents/page").default();
  const form = React.Children.toArray(page.props.children).find(
    child => React.isValidElement<{onCreated?: unknown}>(child) && child.props.onCreated
  );
  assert.ok(React.isValidElement(form));
  hooks.useState.mock.restore();
  const { renderToStaticMarkup } = require("react-dom/server");
  const markup = renderToStaticMarkup(form);
  assert.doesNotMatch(markup, /feature\/contacts-api|CRM360-22/);
  assert.match(markup, /<button[^>]+disabled[^>]*>Create agent/);
});

test("PR Quality opens the details page without advertising an automatic run", t => {
  t.mock.method(hooks, "useContext", () => ({ sample: false }));
  const nav = require.cache[require.resolve("next/navigation")]!;
  nav.exports = { ...navigation, useRouter: () => ({}) };
  t.after(() => { nav.exports = navigation; });
  t.mock.method(hooks, "useEffect", () => {});
  t.mock.method(hooks, "useCallback", (fn: unknown) => fn);
  const agent = {id:3, type:"pr_quality", name:"PR Quality", config:{repo:"org/docs",prNumber:9}};
  t.mock.method(hooks, "useState", (initial: unknown) => [Array.isArray(initial) ? [agent] : false, () => {}]);
  const { renderToStaticMarkup } = require("react-dom/server");
  const markup = renderToStaticMarkup(require("../app/agents/page").default());
  assert.match(markup, />Open<\/button>/);
  assert.doesNotMatch(markup, />Run now<\/button>/);
});

test("History follows the live PR Quality status for only the selected run", t => {
  t.mock.method(hooks, "useContext", () => ({ sample: false }));
  const nav = require.cache[require.resolve("next/navigation")]!;
  nav.exports = { ...navigation, useParams: () => ({ id: "7" }), useRouter: () => ({}),
    useSearchParams: () => new URLSearchParams() };
  t.after(() => { nav.exports = navigation; });
  const state = [{id:7, type:"pr_quality", name:"PR Quality", config:{}},
    [{id:18,status:"queued"}, {id:17,status:"done"}], 18, {id:18,status:"running",log:""}];
  t.mock.method(hooks, "useState", (initial: unknown) => [state.shift() ?? initial, () => {}]);
  t.mock.method(hooks, "useRef", (current: unknown) => ({ current }));
  t.mock.method(hooks, "useEffect", () => {});
  t.mock.method(hooks, "useCallback", (fn: unknown) => fn);
  const { renderToStaticMarkup } = require("react-dom/server");
  const markup = renderToStaticMarkup(require("../app/agents/[id]/page").default());
  const history = markup.split("History</h2>")[1].replace(/<[^>]*>/g, "");
  assert.match(history, /#18running#17done/);
});
