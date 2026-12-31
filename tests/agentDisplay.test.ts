import {test} from "node:test";
import assert from "node:assert/strict";
import {failureReason,triggerLabel,serviceLabel,cardRun} from "../lib/agentDisplay";
import {preflight} from "../lib/agents/preflight";

test("queue translates saved OAuth errors without exposing raw output",()=>{
  assert.match(failureReason('{"error":"claude failed or returned no valid result (exit 1)"}',"Antigravity settings\nStarting claude\nOAuth session expired"),/^Claude /);
  assert.match(failureReason('{"error":"claude failed (exit 1)"}',"Starting claude\nOAuth session expired and could not be refreshed"),/Claude.*sign.in/i);
  assert.match(failureReason('{"error":"No GitHub repository assigned. Check project Settings."}',""),/repository/);
  assert.doesNotMatch(failureReason("private secret","private secret"),/private|secret/);
});
test("trigger labels distinguish manual, cron, watcher, scan and retries",()=>{
  assert.equal(triggerLabel("manual"),"Manual");
  assert.equal(triggerLabel("schedule"),"Scheduled");
  assert.equal(triggerLabel("watcher"),"Automatic · PR watcher");
  assert.equal(triggerLabel("scan"),"Manual · Folder scan");
  assert.equal(triggerLabel("manual",12),"Retry");
  assert.equal(triggerLabel("schedule",null,true),"Automatic · PR watcher");
});
test("shared availability is separate from this project's workload",()=>{
  assert.equal(serviceLabel(1,0),"Execution service available");
  assert.equal(serviceLabel(0,1),"Execution service stopping");
  assert.equal(serviceLabel(0,0),"Execution service offline");
});
test("cards replace stale status and avoid attaching old summaries to a new run",()=>{
  const cached={id:5,status:"running",result:{summary:"old"},pr_ref:"2",jira_ref:null};
  assert.equal(cardRun(cached,[{id:5,status:"done"}])?.status,"done");
  assert.equal(cardRun(cached,[{id:7,status:"failed"},{id:6,status:"queued"}])?.id,7);
  assert.equal(cardRun(cached,[{id:7,status:"failed"}])?.result,null);
  assert.equal(cardRun(cached,[{id:4,status:"queued"}])?.id,5);
});
test("provider checks catch signed out sessions and missing binaries before work",async()=>{
  await assert.rejects(preflight("claude",async()=>'{"loggedIn":false}'),/Claude.*sign.in/i);
  await assert.rejects(preflight("antigravity",async()=>{throw Error("authentication required");}),/Antigravity.*sign.in/i);
  await assert.rejects(preflight("antigravity",async()=>{throw Object.assign(Error(),{code:"ENOENT"});}),/not installed/i);
  await preflight("antigravity",async()=>'{"quota":{}}');
  await preflight("claude",async()=>'{"loggedIn":true}');
});
