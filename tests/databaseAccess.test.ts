import assert from "node:assert/strict";
import {test, after} from "node:test";
import {PGlite} from "@electric-sql/pglite";
import {openSqliteFixture} from "./sqliteFixture";
import {copyFull} from "../scripts/postgresCore";

const {db, close} = openSqliteFixture();
after(close);
db.exec(`
  INSERT INTO teams(id,name) VALUES(1,'A'),(2,'B');
  INSERT INTO members(id,team_id,name) VALUES(10,1,'First'),(20,2,'Other');
  INSERT INTO projects(id,team_id,name,jira_token) VALUES(1,1,'Alpha','private'),(2,2,'Beta',null);
  INSERT INTO chat_conversations(id,project_id,title) VALUES(1,1,'Local'),(2,2,'Other');
`);
const local={teamId:1,memberId:10,projectId:1};

test("SQLite and PostgreSQL repositories enforce identical scopes, IDs and parameter binding",async()=>{
  const {sqliteStore,postgresStore}=await import("../lib/database");
  const pg=new PGlite();
  try {
    await copyFull(db.name,pg);
    for(const store of [sqliteStore(db),postgresStore(pg)]) {
      const projects=await store.projects(1);
      assert.deepEqual(projects.map(p=>p.name),["Alpha"]);
      assert.ok(!("jira_token" in projects[0]));
      assert.deepEqual((await store.conversations(local)).map(r=>r.id),[1]);
      const forged={...local,projectId:2};
      assert.deepEqual(await store.conversations(forged),[]);
      await assert.rejects(store.createConversation(forged));
      await assert.rejects(store.createProject({...local,memberId:20},"Denied"));
      const name="O'Brien $1 ? ; --";
      const p=await store.createProject(local,name);
      assert.equal(p.name,name);
      assert.ok(p.created_at,"missing project creation date");
      assert.equal(p.id,3);
      assert.equal(p.owner_member_id,10);
      assert.equal(await store.createConversation({...local,projectId:p.id}),3);
    }
  } finally {await pg.close();}
});

test("verified PostgreSQL reads reject drift or outages and never route writes to staging",async()=>{
  const {sqliteStore,selectStore}=await import("../lib/database");
  const sqlite=sqliteStore(db);
  let writes=0;
  const pg={...sqlite,createConversation:async()=>++writes};
  assert.equal(selectStore("sqlite",sqlite),sqlite);
  assert.throws(()=>selectStore("postgres",sqlite,pg),/TACIT_DB/);
  assert.throws(()=>selectStore("verify-postgres",sqlite),/PostgreSQL/);
  const checked=selectStore("verify-postgres",sqlite,pg);
  assert.deepEqual(await checked.projects(1),await sqlite.projects(1));
  await checked.createConversation(local);
  assert.equal(writes,0);
  const stale=selectStore("verify-postgres",sqlite,{...pg,projects:async()=>[]});
  await assert.rejects(stale.projects(1),/mismatch/);
  const down=selectStore("verify-postgres",sqlite,{...pg,conversations:async()=>{throw Error("secret");}});
  await assert.rejects(down.conversations(local),/unavailable/);
});

test("unsafe IDs are rejected and database failures never replay a write",async()=>{
  const {postgresStore}=await import("../lib/database");
  let calls=0;
  const store=postgresStore({async query(){
    calls++;
    if(calls===1)return {rows:[{id:"9007199254740993"}]};
    throw Error("lost connection");
  }});
  await assert.rejects(store.projects(1),/ID/);
  await assert.rejects(store.createConversation(local),/lost connection/);
  assert.equal(calls,2);
});
