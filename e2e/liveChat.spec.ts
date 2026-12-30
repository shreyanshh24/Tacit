import Database from "better-sqlite3";
import { test, expect } from "@playwright/test";
import { labeledCases, retrievalIssues } from "../scripts/evalCorpus";
import { chatFailure, gradeAnswer, summarize, type Sample } from "../scripts/chatQuality";

test("synthetic Gemini memory turns", async ({page,context,baseURL}) => {
  test.skip(process.env.EVAL_CHAT !== "1");
  test.setTimeout(750_000);
  await context.addCookies([{name:"tacit_session", value:process.env.TEST_SESSION!, url:baseURL!}]);
  await page.route("**/*", route => route.request().url().startsWith(baseURL!+"/") ? route.continue() : route.abort());
  const rows: Sample[] = [];
  const allCases = labeledCases();
  const selected = process.env.EVAL_CASES?.split(",").filter(Boolean) ?? [];
  const cases = selected.length ? allCases.filter(c => selected.includes(c.name)) : allCases;
  if (selected.length && selected.length !== cases.length) throw Error("Unknown or duplicate case");
  for (const scenario of cases) {
    const {question,name} = scenario;
    await page.goto("/");
    await page.locator('[id^="answer-"]').first().waitFor();
    await page.getByRole("button", { name: "+ New chat" }).click();
    const input = page.getByLabel("Message Tacit");
    await input.fill("/memory "+question);
    const cold = rows.length === 0;
    const post = page.waitForResponse(r => r.url().endsWith("/api/chat") && r.request().method()==="POST");
    const done = page.waitForResponse(async r => {
      if (!/\/api\/conversations\/\d+$/.test(r.url()) || !r.ok()) return false;
      const msg = (await r.json()).messages?.at(-1);
      return msg?.role==="assistant" && msg.status!=="streaming";
    }, {timeout:140_000});
    const previous = process.env.EVAL_DB ? readUsage().length : 0;
    const start = performance.now();
    await input.press("Enter");
    const {assistantMessageId,mode} = await (await post).json();
    expect((await post).request().postDataJSON().conversationId).toBeNull();
    expect(mode).toBe("memory");
    const answer = page.locator("#answer-"+assistantMessageId+" .prose-tacit");
    await answer.waitFor({state:"visible", timeout:140_000});
    const first = Math.round(performance.now()-start);
    const msg = (await (await done).json()).messages.at(-1);
    expect(msg.id).toBe(assistantMessageId);
    await page.locator(".chat-compose-note").filter({hasText:"Enter to send"}).waitFor();
    const total = Math.round(performance.now()-start);
    const sources = (msg.sources ?? []).map((s:{source_id:string}) => s.source_id);
    const failed = msg.status !== "done";
    const retrieval = retrievalIssues(scenario, (msg.sources ?? []).map((s:{source_id:string;content?:string}) =>
      ({sourceId:s.source_id,content:s.content ?? ""})));
    const answerIssues = failed ? ["provider or retrieval error"] : gradeAnswer(name,msg.content,sources);
    const issues = [...retrieval,...answerIssues];
    const sample = {cold,first:failed ? null : first,total:failed ? null : total,issues};
    rows.push(sample);
    console.log(JSON.stringify({workers:process.env.EVAL_WORKERS,name,...sample,retrieval,answerIssues,sources,errorMs:failed ? total : undefined,
      answer:failed ? undefined : msg.content}));
    if (process.env.EVAL_DB) {
      const calls = readUsage().slice(previous);
      console.log("SQLite usage",name,JSON.stringify(calls));
      const streams = calls.filter(row => row.operation === "stream");
      expect.soft(streams).toHaveLength(1);
      for (const row of streams) {
        expect.soft(row).toMatchObject({team_id:1,project_id:1,provider:"gemini",status:failed?"error":"success"});
        if (failed) continue;
        expect.soft(row.first_text_ms).toBeGreaterThan(0);
        expect.soft(row.duration_ms).toBeGreaterThanOrEqual(row.first_text_ms);
        expect.soft(row.duration_ms).toBeLessThanOrEqual(total);
        expect.soft(row.input_tokens).toBeGreaterThan(0);
        expect.soft(row.output_tokens).toBeGreaterThan(0);
        expect.soft(row.total_tokens).toBe(row.input_tokens+row.output_tokens);
        expect.soft(row.cost_source).toBe("estimated");
        if (row.model === "gemini-3.1-flash-lite") {
          expect.soft(row.cost_usd).toBeCloseTo((row.input_tokens*0.25+row.output_tokens*1.5)/1e6,12);
        }
      }
    }
    if (failed) {
      const reason = chatFailure(msg.content);
      console.log("Failure category", reason);
      if (reason === "quota" || reason === "other") break;
    }
  }
  console.log("Summary",JSON.stringify(summarize(rows)));
  expect(rows.filter(r => r.total !== null)).toHaveLength(cases.length);
});

function readUsage() {
  const db = new Database(process.env.EVAL_DB!, {readonly:true});
  try {
    return db.prepare("SELECT * FROM ai_usage ORDER BY id").all() as {
      operation:string; model:string; input_tokens:number; output_tokens:number; total_tokens:number;
      duration_ms:number; first_text_ms:number; cost_usd:number; cost_source:string;
    }[];
  } finally { db.close(); }
}

test("controlled 503 recovery and shared deadline", async ({page,context,baseURL}) => {
  test.skip(!!process.env.TACIT_VECTOR_SEARCH,"Separate provider reliability test");
  test.skip(process.env.EVAL_USAGE === "1","Keep synthetic calls out of the usage audit");
  test.skip(process.env.EVAL_CHAT !== "1");
  test.setTimeout(90_000);
  await context.addCookies([{name:"tacit_session",value:process.env.TEST_SESSION!,url:baseURL!}]);
  await page.route("**/*", route=>route.request().url().startsWith(baseURL!+"/") ? route.continue() : route.abort());
  await page.goto("/");
  await page.locator('[id^="answer-"]').first().waitFor();
  for (const probe of ["RECOVER","STALL"]) {
    await page.getByRole("button",{name:"+ New chat"}).click();
    const input = page.getByLabel("Message Tacit");
    await input.fill("/memory TACIT_CONTROL_"+probe);
    const post = page.waitForResponse(r=>r.url().endsWith("/api/chat"));
    const started = performance.now();
    await input.press("Enter");
    const {assistantMessageId} = await (await post).json();
    const answer = page.locator("#answer-"+assistantMessageId+" .prose-tacit");
    await expect(answer).toContainText(probe==="STALL" ? "Gemini timed out" : "Controlled recovery", {timeout:35_000});
    const ms = Math.round(performance.now()-started);
    console.log("Control", probe, ms);
    if (probe==="STALL") {
      expect(ms).toBeGreaterThanOrEqual(29_900);
      expect(ms).toBeLessThan(33_000);
    }
  }
});
