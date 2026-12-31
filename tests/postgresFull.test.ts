import { test, after } from "node:test";
import assert from "node:assert/strict";
import { PGlite } from "@electric-sql/pglite";
import { openSqliteFixture } from "./sqliteFixture";

const {db,close}=openSqliteFixture();
after(close);
db.exec(`
  INSERT INTO teams(id,name) VALUES(1,'One');
  INSERT INTO members(id,team_id,name) VALUES(1,1,'Test');
  INSERT INTO projects(id,team_id,name) VALUES(10,1,'A'),(20,1,'B');
  INSERT INTO decisions(id,project_id,decision) VALUES(1,10,'Original');
  INSERT INTO chat_conversations(id,project_id,member_id) VALUES(1,10,1);
  INSERT INTO chat_messages(id,conversation_id,role,content,meta) VALUES(77,1,'assistant','₹500','{"v":1}');
  INSERT INTO source_review_acknowledgments VALUES(10,'answer',77,'v1',1,'today','fixture');
  INSERT INTO agents(id,project_id,type) VALUES(1,10,'tester');
  INSERT INTO agent_runs(id,agent_id,result) VALUES(42,1,'{"passed":1}');
  INSERT INTO test_outcomes(run_id,project_id,ticket,branch,repo,command,verdict,assertions)
    VALUES(42,10,'T-1','main','local','test','pass','[]');
  INSERT INTO google_accounts VALUES('subject',1,123);
  INSERT INTO auth_sessions VALUES('hash',1,10,1900000000000);
  INSERT INTO github_accounts VALUES(1,123,'login','encrypted-fixture');
  INSERT INTO ai_usage(team_id,project_id,provider,operation,status,attempts,duration_ms,cost_usd)
    VALUES(1,10,'fixture','json','success',1,1.25,0.0000007);
`);

test("full snapshot covers every SQLite application table and preserves the earlier core",async()=>{
  const {copyCore,copyFull}=await import("../scripts/postgresCore");
  const pg=new PGlite();
  try {
    await copyCore(db.name,pg);
    db.exec("INSERT INTO documents(project_id,source,content) VALUES(10,'upload','Added later')");
    const counts=await copyFull(db.name,pg);
    const tables=db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").pluck().all();
    assert.deepEqual(Object.keys(counts).sort(),[...tables,"unassigned_documents"].sort());
    assert.equal((await pg.query("SELECT * FROM tacit_core.documents")).rows.length,0);
    assert.equal(counts.documents,1);
    assert.equal(counts.test_outcomes,1);
    assert.deepEqual((await pg.query("SELECT content,meta FROM tacit_full.chat_messages")).rows,[{content:"₹500",meta:'{"v":1}'}]);
    assert.deepEqual((await pg.query("SELECT cost_usd FROM tacit_full.ai_usage")).rows,[{cost_usd:0.0000007}]);
    assert.deepEqual((await pg.query("SELECT encrypted FROM tacit_full.github_accounts")).rows,[{encrypted:"encrypted-fixture"}]);
    assert.deepEqual((await pg.query("INSERT INTO tacit_full.chat_messages(conversation_id,role) VALUES(1,'user') RETURNING id::int")).rows,[{id:78}]);
    await assert.rejects(copyFull(db.name,pg),/already exists/);
    assert.equal(db.prepare("SELECT count(*) FROM chat_messages").pluck().get(),1);
  } finally {await pg.close();}
});

test("cross-project test evidence and review links roll back the whole snapshot",async()=>{
  const {copyFull}=await import("../scripts/postgresCore");
  const pg=new PGlite();
  try {
    for (const table of ["test_outcomes","source_review_acknowledgments"]) {
      db.exec("UPDATE "+table+" SET project_id=20");
      await assert.rejects(copyFull(db.name,pg),/project/i);
      db.exec("UPDATE "+table+" SET project_id=10");
      assert.equal((await pg.query("SELECT 1 FROM pg_namespace WHERE nspname='tacit_full'")).rows.length,0);
    }
  } finally {await pg.close();}
});

test("unmapped tables or columns cannot be silently skipped",async()=>{
  const {copyFull}=await import("../scripts/postgresCore");
  const pg=new PGlite();
  try {
    db.exec("CREATE TABLE new_memory(id INTEGER)");
    await assert.rejects(copyFull(db.name,pg),/new_memory/);
    db.exec("DROP TABLE new_memory; ALTER TABLE plans ADD COLUMN new_field TEXT");
    await assert.rejects(copyFull(db.name,pg),/new_field/);
  } finally {await pg.close();}
});
