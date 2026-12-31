import { test, after } from "node:test";
import assert from "node:assert/strict";
import { PGlite } from "@electric-sql/pglite";
import { openSqliteFixture } from "./sqliteFixture";

const {db,close}=openSqliteFixture();
after(close);
db.exec(`
  INSERT INTO teams(id,name) VALUES(1,'One');
  INSERT INTO members(id,team_id,name) VALUES(1,1,'Test');
  INSERT INTO projects(id,team_id,name,owner_member_id,jira_token)
    VALUES(10,1,'A',1,'never-copy'),(20,1,'B',1,NULL);
  INSERT INTO documents(id,project_id,source,content,embedding) VALUES
    (7,10,'upload','Original ₹500',X'00FF00AA'),(8,10,'upload','New','[0.2,0.3]'),
    (9,NULL,'upload','Unassigned',NULL),(99,10,'upload','Deleted',NULL);
  DELETE FROM documents WHERE id=99;
  INSERT INTO decisions(id,project_id,decision,source_document_id)
    VALUES(2,10,'Old',7),(4,10,'Current',8);
  INSERT INTO decision_versions(project_id,previous_id,decision_id,version,changed_by,reason)
    VALUES(10,2,4,2,1,'Updated');
`);

test("copy preserves IDs, citations, embedding formats and sequence gaps without changing SQLite",async()=>{
  const {copyCore}=await import("../scripts/postgresCore");
  const pg=new PGlite();
  try {
    await copyCore(db.name,pg);
    assert.deepEqual((await pg.query(`SELECT d.content,encode(d.embedding_blob,'hex') AS hex,
      n.embedding_text FROM tacit_core.decision_versions v
      JOIN tacit_core.decisions a ON a.id=v.previous_id
      JOIN tacit_core.documents d ON d.id=a.source_document_id
      JOIN tacit_core.decisions b ON b.id=v.decision_id
      JOIN tacit_core.documents n ON n.id=b.source_document_id`)).rows,
      [{content:"Original ₹500",hex:"00ff00aa",embedding_text:"[0.2,0.3]"}]);
    assert.equal((await pg.query("SELECT * FROM tacit_core.documents")).rows.length,2);
    assert.deepEqual((await pg.query("SELECT content FROM tacit_core.unassigned_documents")).rows,[{content:"Unassigned"}]);
    assert.ok(!("jira_token" in (await pg.query<Record<string,unknown>>("SELECT * FROM tacit_core.projects")).rows[0]));
    assert.deepEqual((await pg.query("INSERT INTO tacit_core.documents(project_id,source,content) VALUES(10,'upload','next') RETURNING id::int")).rows,[{id:100}]);
    await assert.rejects(copyCore(db.name,pg),/already exists/);
    assert.equal((await pg.query("SELECT * FROM tacit_core.documents")).rows.length,3);
    assert.equal(db.prepare("SELECT jira_token FROM projects WHERE id=10").pluck().get(),"never-copy");
    assert.equal(db.prepare("SELECT seq FROM sqlite_sequence WHERE name='documents'").pluck().get(),99);
  } finally {await pg.close();}
});

test("a cross-project citation aborts the whole copy including schema creation",async()=>{
  const {copyCore}=await import("../scripts/postgresCore");
  const pg=new PGlite();
  try {
    db.exec("UPDATE documents SET project_id=20 WHERE id=8");
    await assert.rejects(copyCore(db.name,pg),/foreign key|project/i);
    assert.equal((await pg.query("SELECT 1 FROM pg_namespace WHERE nspname='tacit_core'")).rows.length,0);
  } finally {await pg.close();}
});
