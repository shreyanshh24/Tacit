import {test,after} from "node:test";
import assert from "node:assert/strict";
import {readFileSync,writeFileSync} from "node:fs";
import {PGlite} from "@electric-sql/pglite";
import {openSqliteFixture} from "./sqliteFixture";
import {copyFull} from "../scripts/postgresCore";
import {requireProjectId} from "../lib/projectScope";

const upgradePath=process.cwd()+"/scripts/postgres-dependency-key.sql";
const {db,close}=openSqliteFixture();
after(close);
const p=requireProjectId(1);
db.exec(`
  INSERT INTO teams(id,name) VALUES(1,'A'),(2,'B');
  INSERT INTO members(id,team_id,name) VALUES(1,1,'Alex'),(2,2,'Other');
  INSERT INTO projects(id,team_id,name) VALUES(1,1,'Here'),(2,2,'There');
  INSERT INTO documents(id,project_id,source,source_id,content) VALUES
    (1,1,'jira','PAY-1','old'),(2,1,'jira','PAY-2','related');
  INSERT INTO decisions(id,project_id,title,decision,source_ids,source_document_id) VALUES
    (1,1,'Policy','First','["PAY-1"]',1),(2,2,'Private','Secret','["PAY-1"]',NULL),
    (3,1,'Blocked','Unsafe','["docs/legacy.md"]',NULL);
  INSERT INTO jira_ticket_links VALUES(1,'PAY-1','PAY-2');
  INSERT INTO plans(id,project_id,title) VALUES(1,1,'Launch');
  INSERT INTO assumptions(id,plan_id,text) VALUES(1,1,'Pricing unchanged');
  INSERT INTO assumption_dependencies(project_id,assumption_id,decision_id,ticket,via)
    VALUES(1,1,1,'PAY-2','PAY-1');
`);

test("both stores preserve history, inherited ticket links and version-specific reviews",async()=>{
  const {sqliteDecisions,postgresDecisions}=await import("../lib/decisionStore");
  const pg=new PGlite();
  try{
    await copyFull(db.name,pg);
    await pg.exec(`ALTER TABLE tacit_full.assumption_dependencies DROP CONSTRAINT assumption_dependencies_pkey,
      ADD PRIMARY KEY(project_id,assumption_id,decision_id)`);
    const upgrade=readFileSync(upgradePath,"utf8");
    await pg.exec(upgrade);
    await pg.exec(upgrade);
    await pg.exec("INSERT INTO tacit_full.assumption_dependencies(project_id,assumption_id,decision_id,ticket) VALUES(1,1,1,'PAY-3')");
    await pg.exec("DELETE FROM tacit_full.assumption_dependencies WHERE ticket='PAY-3'");
    const local=sqliteDecisions(db),remote=postgresDecisions(pg,work=>pg.transaction(work));
    for(const store of [local,remote]){
      assert.deepEqual((await store.history(p)).map(d=>d.id),[3,1]);
      // Tips can include a flagged record. Reading it back applies the source rules.
      assert.deepEqual((await store.tips(p)).map(d=>d.id),[3,1]);
      assert.deepEqual((await store.current(p,[3,2,1])).map(m=>m.entry.id),[1]);
      assert.equal((await store.revise(p,1,{id:1,replacementId:2,reason:"foreign"})).status,404);
      assert.equal((await store.revise(p,1,{id:3,text:"Unsafe",reason:"blocked"})).status,409);
      assert.equal((await store.revise(p,2,{id:1,text:"Unsafe",reason:"foreign"})).status,403);
      const save=await store.plan(p,"Launch","Launch PAY-2");
      const change={id:1,text:"Second",reason:"cost"};
      const second=await store.revise(p,1,change);
      assert.equal(second.status,201);
      assert.equal((await store.revise(p,1,change)).status,409);
      const id=second.decisionId!;
      await save([{text:"Unchanged",risk:"high",why_load_bearing:"cost",stated_or_implicit:"implicit"}]);
      assert.equal((await store.warnings(p)).get(id)?.length,2);
      assert.equal((await store.warnings(p)).get(id)?.[0].via,"PAY-1");
      const input={assumptionId:1,decisionId:id,memberId:1,status:"valid" as const};
      assert.equal((await store.resolve(p,{...input,memberId:2})).status,403);
      assert.equal((await store.resolve(p,input)).status,200);
      assert.equal((await store.warnings(p)).get(id)?.[0].resolution?.reviewedBy,"Alex");
      const third=await store.revise(p,1,{...change,id,text:"Third"});
      assert.deepEqual((await store.tips(p)).map(d=>d.decision).sort(),["Third","Unsafe"]);
      assert.deepEqual((await store.current(p,[1,id,third.decisionId!])).map(m=>m.entry.decision),["Third"]);
      assert.equal(third.version,3);
      const matches=await store.memory(p,["PAY-2"]);
      assert.deepEqual(matches.map(m=>[m.entry.id,m.relatedVia?.to]),[[third.decisionId,"PAY-1"]]);
      assert.deepEqual(await store.memory(p,["PAY-10"]),[]);
      assert.equal((await store.successors(p,[1])).get(1)?.[0].currentDecision,"Third");
      assert.equal((await store.resolve(p,input)).status,409);
      assert.equal((await store.warnings(p)).get(third.decisionId!)?.[0].resolution,null);
      const rows=await store.history(p);
      assert.equal(rows.length,4);
      assert.equal(rows.find(r=>r.id===1)?.source_document_id,1);
      assert.equal(rows.find(r=>r.id===id)?.supersededBy,third.decisionId);
      assert.equal(rows.find(r=>r.version===3)?.changedByName,"Alex");
      assert.deepEqual(await store.links(p),{tickets:[{ticket:"PAY-1",decision_id:1}],
        related:[{ticket:"PAY-1",related:"PAY-2"}]});
      assert.equal((await store.warnings(requireProjectId(2))).size,0);
    }
    for(const store of [local,remote]){
      const doc={id:2,source:"jira",source_id:"PAY-2",ts:null,content:"related"};
      const extracted={title:"New",decision:"New rule",reasoning:null,outcome:"unknown",alternatives:"[]",people:"[]"};
      assert.equal(await store.extract(p,doc,"PAY-2","key","hash",extracted),"decisions");
      assert.equal(await store.extract(p,doc,"PAY-2","key","hash",extracted),"skipped");
      assert.equal((await store.memory(p,["PAY-2"]))[0].entry.decision,"New rule");
    }
    for(const store of [local,remote]){
      const tickets=[{source_id:"PAY-1",relatedKeys:[]},{source_id:"PAY-2",relatedKeys:[]}];
      await store.refreshLinks(p,"PAY",tickets,[]);
      assert.equal((await store.warnings(p)).size,0);
      await store.refreshLinks(p,"PAY",[{...tickets[0],relatedKeys:["PAY-2"]},tickets[1]],[]);
      assert.equal((await store.warnings(p)).size,1);
    }
  }finally{await pg.close();}
});

test("loading samples preserves the original documents cited by existing decisions",async()=>{
  writeFileSync("data/seed.json",JSON.stringify({documents:[]}));
  db.exec("UPDATE documents SET superseded_at='yesterday'");
  const {loadSampleIntoProject}=await import("../lib/ingest");
  await loadSampleIntoProject(p);
  assert.equal(db.prepare("SELECT content FROM documents WHERE id=1").pluck().get(),"old");
});
