import {after,test} from "node:test";
import assert from "node:assert/strict";
import {PGlite} from "@electric-sql/pglite";
import Database from "better-sqlite3";
import {openSqliteFixture} from "./sqliteFixture";
import {copyFull} from "../scripts/postgresCore";

const {db,close}=openSqliteFixture();
after(close);
test("full audit detects old history drift, sequence regression and obsolete keys without writes",async()=>{
  db.exec(`INSERT INTO teams(id,name) VALUES(1,'Alpha');
    INSERT INTO projects(id,name,team_id) VALUES(1,'Project',1);
    INSERT INTO agents(id,type,project_id) VALUES(1,'tester',1);
    INSERT INTO documents(source,content,embedding) VALUES('upload','unassigned',X'00000000');`);
  for(let i=1;i<=22;i++) db.prepare("INSERT INTO agent_runs(agent_id,log) VALUES(1,?)").run("secret "+i);
  db.exec("DELETE FROM agent_runs WHERE id=22");
  const pg=new PGlite();
  const source=new Database(db.name,{readonly:true});
  try{
    const {auditSnapshot}=await import("../scripts/snapshotAudit");
    const counts=await copyFull(db.name,pg);
    const audit=async()=>{
      await pg.exec("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
      try{return await auditSnapshot(source,pg);}
      finally{await pg.exec("ROLLBACK");}
    };
    const result=await audit();
    assert.equal(result.tables,Object.keys(counts).length);
    assert.deepEqual(result.issues,[]);
    // A rolled-back insert consumes a PostgreSQL ID even when no row remains.
    await pg.exec("BEGIN; INSERT INTO tacit_full.agent_runs(agent_id) VALUES(1); ROLLBACK");
    assert.ok((await audit()).issues.includes("agent_runs: sequence ahead"));
    await pg.exec(`UPDATE tacit_full.agent_runs SET log='private' WHERE id=1;
      SELECT setval('tacit_full.agent_runs_id_seq',21,true);
      ALTER TABLE tacit_full.assumption_dependencies DROP CONSTRAINT assumption_dependencies_pkey,
        ADD PRIMARY KEY(project_id,assumption_id,decision_id);`);
    const findings=await audit();
    assert.ok(findings.issues.includes("agent_runs: data mismatch"));
    assert.ok(findings.issues.includes("agent_runs: sequence behind"));
    assert.ok(findings.issues.includes("assumption_dependencies: primary key mismatch"));
    assert.doesNotMatch(JSON.stringify(findings),/secret|private/);
    assert.equal((await pg.query("SELECT log FROM tacit_full.agent_runs WHERE id=1")).rows.length,1);
    assert.equal(db.prepare("SELECT log FROM agent_runs WHERE id=1").pluck().get(),"secret 1");
  }finally{source.close();await pg.close();}
});