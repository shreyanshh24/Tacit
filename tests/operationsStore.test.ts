import {after,test} from "node:test";
import assert from "node:assert/strict";
import {PGlite} from "@electric-sql/pglite";
import {openSqliteFixture} from "./sqliteFixture";
import {copyFull} from "../scripts/postgresCore";

const {db,close}=openSqliteFixture();
after(close);
db.exec(`
  INSERT INTO teams(id,name) VALUES(1,'A'),(2,'B');
  INSERT INTO members(id,team_id,name) VALUES(1,1,'Alex'),(2,2,'Sam');
  INSERT INTO google_accounts VALUES('one',1,1),('two',2,1);
  INSERT INTO projects(id,team_id,name,owner_member_id) VALUES(1,1,'Alpha',1),(2,2,'Beta',2);
`);
const evidence={ticket:"PAY-1",branch:"main",repo:"acme/app",command:"test",verdict:"fail" as const,
  tests:[{name:"price",status:"failed" as const}],commit:"a".repeat(40)};
const usage={provider:"local",model:"demo",operation:"stream",status:"success",attempts:2,
  input_tokens:0,output_tokens:4,total_tokens:4,duration_ms:20,first_text_ms:10,cost_usd:0.01,cost_source:"estimated"};

test("both engines scope schedules, runs, approvals, OAuth state, Jira connections and usage",async()=>{
  const {sqliteOperations,postgresOperations}=await import("../lib/operationsStore");
  const pg=new PGlite();
  try{
    await copyFull(db.name,pg);
    for(const store of [sqliteOperations(db),postgresOperations(pg,fn=>pg.transaction(fn))]){
      const agent=await store.create(1,"tester","Tests","{}","0 9 * * *");
      assert.deepEqual((await store.scheduled()).map(a=>a.id),[agent.id]);
      assert.equal(await store.agent(2,agent.id),undefined);
      const run=await store.begin(1,agent.id,"schedule","{}");
      assert.equal(await store.begin(2,agent.id,"manual","{}"),undefined);
      assert.ok(run);
      assert.equal(await store.begin(1,agent.id,"schedule","{}"),undefined);
      assert.equal(await store.progress(2,run,"log","foreign"),false);
      assert.equal(await store.progress(1,run,"log","running"),true);
      assert.ok(!("log" in (await store.latest(1))[0]));
      assert.equal(await store.run(2,agent.id,run),undefined);
      assert.equal((await store.run(1,agent.id,run))?.log,"running");
      assert.equal(await store.finish(2,run,"done","{}",null,null,evidence),false);
      assert.equal(await store.finish(1,run,"done","{}",null,null,evidence),true);
      assert.equal(await store.progress(1,run,"log","late"),false);
      assert.equal(await store.finish(1,run,"failed","{}",null,null),false);
      assert.equal((await store.outcomes(1))[0].commit_sha,evidence.commit);
      assert.equal((await store.approved(1,["PAY-1"])).length,0);
      assert.equal(await store.reviewTest(1,2,run,"approve"),403);
      assert.equal(await store.reviewTest(1,1,run,"approve"),200);
      assert.equal(await store.reviewTest(1,1,run,"reject"),409);
      assert.equal((await store.approved(1,["PAY-1"])).length,1);
      assert.equal(await store.remove(1,agent.id),false);
      const scrum=await store.create(1,"scrum","Scrum","{}",null);
      const meeting=(await store.begin(1,scrum.id,"manual","{}"))!;
      const transcript={name:"daily",text:"PAY-1"};
      const ideas=[{title:"Limit",decision:"Limit retries",ticketKeys:["PAY-1"]},{title:"Other",decision:"Skip"}];
      await store.queue(1,meeting,transcript,["PAY-1"],ideas);
      await store.queue(1,meeting,transcript,["PAY-1"],ideas);
      const proposals=await store.proposals(1);
      assert.equal(proposals.length,2);
      assert.equal((await store.review(2,2,proposals[1].id,"approve")).status,404);
      assert.equal((await store.review(1,1,proposals[1].id,"approve")).status,200);
      assert.equal((await store.review(1,1,proposals[1].id,"approve")).status,409);
      assert.equal((await store.review(1,1,proposals[0].id,"reject")).status,200);
      assert.equal(await store.saveAccount(1,42,"alex","opaque"),true);
      assert.equal(await store.saveAccount(1,43,"other","other"),false);
      assert.equal(await store.rotate(1,"stale","new"),false);
      await store.attempt(1,1,"state","session",1);
      assert.equal(await store.consume(1,1,"state","wrong",2),false);
      assert.equal(await store.consume(1,1,"state","session",2),true);
      assert.equal(await store.consume(1,1,"state","session",2),false);
      assert.equal(await store.bind(2,1,42,55,"acme/app"),false);
      assert.equal(await store.bind(1,1,42,55,"acme/app"),true);
      assert.equal((await store.binding(1))?.repo,"acme/app");
      await store.disconnect(1);
      assert.equal((await store.binding(1))?.repo,null);
      assert.equal(await store.saveJira(1,2,"url","email","private","PAY"),false);
      assert.equal(await store.saveJira(1,1,"url","email","private","PAY"),true);
      assert.equal((await store.jira(1))?.jira_token,"private");
      const project=(await store.jira(1))!;
      const ticket={source:"jira" as const,source_id:"PAY-1",author:"A",ts:"today",title:"Price",content:"old",relatedKeys:[]};
      const publish=(content:string)=>store.publishJira(project,1,"PAY",[{...ticket,content}],[Buffer.alloc(4)],[],[]);
      assert.equal(await publish("old"),0);
      const before=await store.jiraSnapshot(1,["PAY-1"]);
      assert.equal(before.length,1);
      await publish("old");
      assert.deepEqual(await store.jiraSnapshot(1,["PAY-1"]),before);
      await publish("edited");
      assert.notDeepEqual(await store.jiraSnapshot(1,["PAY-1"]),before);
      assert.equal(await store.publishJira(project,1,"PAY",[],[],["PAY-1"],before),0);
      const current=await store.jiraSnapshot(1,["PAY-1"]);
      assert.equal(current.length,1);
      assert.equal(await store.publishJira(project,1,"PAY",[],[],["PAY-1"],current),1);
      assert.deepEqual(await store.jiraSnapshot(1,["PAY-1"]),[]);
      await store.saveJira(1,1,"new","email","private","PAY");
      assert.equal(await publish("stale"),null);
      assert.equal(await store.record(2,1,usage),false);
      assert.equal(await store.record(1,1,usage),true);
      assert.equal((await store.usage(1))[0].input_tokens,0);
      assert.deepEqual(await store.usage(2),[]);
    }
    for(const table of ["decisions","decision_ticket_links"]){
      assert.equal(db.prepare("SELECT count(*) FROM "+table).pluck().get(),1);
      assert.equal((await pg.query("SELECT * FROM tacit_full."+table)).rows.length,1);
    }
  }finally{await pg.close();}
});

test("a failed evidence insert rolls back completion",async()=>{
  const {sqliteOperations}=await import("../lib/operationsStore");
  const store=sqliteOperations(db);
  const agent=store.create(1,"tester","Rollback","{}",null);
  const run=store.begin(1,agent.id,"manual","{}")!;
  db.exec("CREATE TRIGGER reject_test BEFORE INSERT ON test_outcomes BEGIN SELECT RAISE(ABORT,'forced'); END");
  assert.throws(()=>store.finish(1,run,"done","{}",null,null,evidence),/forced/);
  assert.equal(store.run(1,agent.id,run)?.status,"running");
});

test("an incomplete project Jira connection cannot borrow server credentials",async t=>{
  const {fetchJiraIssues}=await import("../lib/jira");
  const fetch=t.mock.method(globalThis,"fetch",async()=>Response.json({issues:[]}));
  process.env.JIRA_EMAIL="demo";
  process.env.JIRA_API_TOKEN="demo";
  await assert.rejects(fetchJiraIssues("PAY",{baseUrl:"https://project.invalid"}));
  assert.equal(fetch.mock.callCount(),0);
});

test("node-postgres bigint flags preserve disabled schedules",async()=>{
  const {postgresOperations}=await import("../lib/operationsStore");
  const store=postgresOperations({query:async()=>({rows:[{id:"9",project_id:"1",enabled:"0"}]})});
  assert.equal((await store.agents(1))[0].enabled,0);
});

test("reviewer IDs from node-postgres compare as numbers",async()=>{
  const {postgresOperations}=await import("../lib/operationsStore");
  const store=postgresOperations({query:async()=>({rows:[{run_id:"9",project_id:"1",reviewed_by:"7"}]})});
  const [record]=await store.outcomes(1);
  assert.deepEqual(record,{run_id:9,project_id:1,reviewed_by:7});
});
