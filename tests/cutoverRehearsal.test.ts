import {test} from "node:test";
import assert from "node:assert/strict";
import Database from "better-sqlite3";
import {join} from "node:path";
import {existsSync} from "node:fs";
import {openSqliteFixture} from "./sqliteFixture";

test("cutover includes WAL-only writes, isolates credentials and preserves the source",async t=>{
  const {db,close}=openSqliteFixture();
  t.after(close);
  db.pragma("wal_autocheckpoint=0");
  db.pragma("wal_checkpoint(TRUNCATE)");
  db.exec(`INSERT INTO teams(id,name) VALUES(1,'Test');
    INSERT INTO members(id,team_id,name) VALUES(1,1,'Owner');
    INSERT INTO projects(id,team_id,name,jira_token) VALUES(1,1,'Project','secret');
    INSERT INTO google_accounts VALUES('one',1,1);
    INSERT INTO github_accounts VALUES(1,1,'account','encrypted');
    INSERT INTO auth_sessions VALUES('session',1,1,200);
    INSERT INTO login_challenges VALUES('browser','challenge',200);
    INSERT INTO github_attempts VALUES('state','hash',1,1,200);
    INSERT INTO plans(id,project_id) VALUES(1,1);
    INSERT INTO assumptions(id,plan_id) VALUES(1,1);
    INSERT INTO decisions(id,project_id) VALUES(1,1);
    INSERT INTO documents(source,content,project_id) VALUES('upload','only in WAL',1);`);
  const ddl=db.prepare("SELECT sql FROM sqlite_master WHERE name='assumption_dependencies'").pluck().get() as string;
  db.exec("DROP TABLE assumption_dependencies;"+ddl.replace("decision_id, ticket)","decision_id)")+";");
  db.exec("INSERT INTO assumption_dependencies VALUES(1,1,1,'PAY-1','PAY-2')");
  const key=(conn:Database.Database)=>(conn.pragma("table_info(assumption_dependencies)") as {pk:number}[]).filter(c=>c.pk).length;
  assert.equal(key(db),3);
  assert.ok(existsSync(db.name+"-wal"));
  const {withSnapshot}=await import("../scripts/cutoverSnapshot");
  let file="";
  await withSnapshot(db.name,async(dir)=>{
    file=join(dir,"baseline.db");
    const copy=new Database(file,{readonly:true,fileMustExist:true});
    try{
      assert.equal(key(copy),4);
      assert.deepEqual(copy.prepare("SELECT * FROM assumption_dependencies").all(),db.prepare("SELECT * FROM assumption_dependencies").all());
      assert.equal(copy.prepare("SELECT content FROM documents").pluck().get(),"only in WAL");
      assert.equal(copy.prepare("SELECT jira_token FROM projects").pluck().get(),null);
      assert.equal(copy.prepare("SELECT encrypted FROM github_accounts").pluck().get(),"");
      for(const table of ["auth_sessions","login_challenges","github_attempts"])
        assert.equal(copy.prepare("SELECT count(*) FROM "+table).pluck().get(),0);
    }finally{copy.close();}
  });
  assert.equal(existsSync(file),false);
  assert.equal(key(db),3);
  assert.equal(db.prepare("SELECT jira_token FROM projects").pluck().get(),"secret");
  assert.equal(db.prepare("SELECT encrypted FROM github_accounts").pluck().get(),"encrypted");
  assert.equal(db.prepare("SELECT count(*) FROM auth_sessions").pluck().get(),1);
  await assert.rejects(withSnapshot(db.name,async dir=>{
    file=join(dir,"baseline.db");
    throw Error("abort rehearsal");
  }),/abort rehearsal/);
  assert.equal(existsSync(file),false);
});
