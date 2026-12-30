import assert from "node:assert/strict";
import { after, beforeEach, mock, test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { openSqliteFixture } from "./sqliteFixture";
import { findScrumDecisionMemory } from "../lib/agents/scrumDecisionMemory";

const { db, close } = openSqliteFixture();
after(close);
db.exec("INSERT INTO teams(id,name) VALUES(1,'T'); INSERT INTO members(id,team_id,name) VALUES(7,1,'Alex'); INSERT INTO projects(id,team_id,name) VALUES(100,1,'A'),(101,1,'B')");
test("history links show who, when and why, with editing only on the current version",async()=>{
  const {default: Versions} = await import("../components/DecisionVersions");
  const item = {id:3,title:"Fee",decision:"Updated fee",version:2,replaces:1,
    supersededBy:6,changedBy:7,changedByName:"Alex",changedAt:"2026-03-04 10:00:00",changeReason:"Policy revision"};
  const render = (supersededBy:number|null) => renderToStaticMarkup(createElement(Versions,{
    item:{...item,supersededBy}, decisions:[], reload:async()=>{},
  }));
  const markup = render(6);
  for(const text of ["Version 2","Alex","2026-03-04","Policy revision","?decision=1","?decision=6"])
    assert.ok(markup.includes(text),text);
  assert.doesNotMatch(markup,/New version/);
  assert.match(render(null),/New version/);
});
let session = {projectId: 100, memberId: 7};
mock.module("../lib/session", {namedExports:{getSession:async()=>session}});
beforeEach(() => {
  session = {projectId:100,memberId:7};
  db.exec(`DELETE FROM decisions;
    INSERT INTO decisions(id,project_id,title,decision,source_ids,ts) VALUES
    (1,100,'Fee','Old fee','["PAY-4"]','2026-12-01'),
    (2,100,'Another rule','Keep me','["PAY-4"]','2026-11-01'),
    (3,100,'New fee','Updated fee','["OPS-7"]','2026-10-01'),
    (4,101,'Foreign','Private','["PAY-4"]',NULL),
    (5,100,'Unsafe','Unverified','["docs/legacy.md"]',NULL);`);
});

async function replace(id:number, data:object) {
  const api = await import("../app/api/decisions/versions/route");
  return api.POST(new Request("http://localhost/api/decisions/versions",{
    method:"POST",headers:{"Content-Type":"application/json"},
    body:JSON.stringify({id,reason:"Approved policy change",...data}),
  }));
}

test("three versions preserve original rows, exact ticket scope and unrelated decisions",async()=>{
  const original=db.prepare("SELECT * FROM decisions WHERE id=1").get();
  assert.equal((await replace(1,{replacementId:3})).status,201);
  const response=await replace(3,{text:"Final fee",memberId:999,projectId:101});
  assert.equal(response.status,201);
  const {decisionId}=await response.json();
  assert.deepEqual(db.prepare("SELECT * FROM decisions WHERE id=1").get(),original);
  for(const strategy of ["indexed","json"] as const){
    const rows=findScrumDecisionMemory(db,100,["PAY-4","OPS-7"],strategy);
    assert.deepEqual(rows.map(r=>r.entry.decision),["Final fee","Keep me"]);
    assert.deepEqual(rows[0].ticketKeys.sort(),["OPS-7","PAY-4"]);
    assert.deepEqual(findScrumDecisionMemory(db,100,["PAY-40"],strategy),[]);
  }
  assert.equal(findScrumDecisionMemory(db,100,["PAY-4"])[0].entry.id,decisionId);
  const api=await import("../app/api/decisions/route");
  const {decisions}=await (await api.GET()).json();
  const byId = new Map<number,Record<string,unknown>>(decisions.map((d:{id:number})=>[d.id,d]));
  assert.equal(byId.get(1)?.supersededBy,3);
  assert.equal(byId.get(3)?.supersededBy,decisionId);
  assert.equal(byId.get(decisionId)?.version,3);
  assert.equal(byId.get(decisionId)?.replaces,3);
  assert.equal(byId.get(decisionId)?.changedBy,7);
  assert.ok(byId.get(decisionId)?.changedAt);
  assert.equal(byId.get(decisionId)?.changeReason,"Approved policy change");
  assert.deepEqual(byId.get(decisionId)?.source_ids,[]);
  assert.equal(byId.has(4),false);
});

test("rejects unauthenticated, cross-project, flagged, cyclic and stale writes atomically",async()=>{
  session.memberId=0;
  assert.equal((await replace(1,{replacementId:3})).status,403);
  session.memberId=7;
  for(const [id,replacementId] of [[4,1],[1,4],[1,5],[1,1]]){
    assert.ok((await replace(id,{replacementId})).status>=400);
  }
  assert.equal((await replace(1,{text:"  "})).status,400);
  assert.equal((await replace(1,{replacementId:3})).status,201);
  for(const [id,replacementId] of [[3,1],[2,3],[1,2]]){
    assert.equal((await replace(id,{replacementId})).status,409);
  }
  assert.equal((await replace(1,{text:"Concurrent edit"})).status,409);
  assert.equal(db.prepare("SELECT count(*) FROM decisions").pluck().get(),5);
});

test("an ineligible latest version cannot revive superseded instructions",async()=>{
  assert.equal((await replace(1,{replacementId:3})).status,201);
  db.exec("UPDATE decisions SET source_document_id=999 WHERE id=3");
  assert.deepEqual(findScrumDecisionMemory(db,100,["PAY-4"]).map(r=>r.entry.id),[2]);
  assert.deepEqual(findScrumDecisionMemory(db,101,["PAY-4"]).map(r=>r.entry.id),[4]);
});
