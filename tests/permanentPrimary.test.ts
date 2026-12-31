import test from "node:test";
import assert from "node:assert/strict";
import {existsSync,mkdirSync,readFileSync,writeFileSync} from "node:fs";
import Database from "better-sqlite3";
import {openSqliteFixture} from "./sqliteFixture";

const {db,close}=openSqliteFixture();
import {after} from "node:test";
after(close);

test("promotion blocks cached SQLite, missing credentials and stale overrides",async()=>{

  const {getDb}=await import("../lib/db");
  const stores=await import("../lib/workspaceDb");
  mkdirSync(".tacit-local");
  writeFileSync(".tacit-local/primary","postgres");
  assert.throws(()=>getDb(),/TACIT_DB_MODE/);
  for(const open of [stores.workspaceDb,stores.featureDb,stores.decisionDb,stores.memoryDb,stores.liveDb,stores.operationsDb]){
    assert.throws(()=>open(),/primary credentials/);
  }
  process.env.TACIT_DB_MODE="sqlite";
  try{assert.throws(()=>stores.workspaceDb(),/conflict/);}
  finally{delete process.env.TACIT_DB_MODE;}
});

test("online backup restores WAL rows, preserves credentials and keeps the original unchanged",async()=>{

  const {verifiedCopy}=await import("../scripts/verifiedCopy");
  db.pragma("wal_autocheckpoint=0");
  db.pragma("wal_checkpoint(TRUNCATE)");
  db.exec(`INSERT INTO teams(id,name) VALUES(1,'Team');
    INSERT INTO members(id,team_id,name) VALUES(1,1,'Member');
    INSERT INTO projects(id,team_id,name,jira_token) VALUES(1,1,'Project','private');
    INSERT INTO google_accounts VALUES('sub',1,1);
    INSERT INTO github_accounts VALUES(1,1,'account','grant');
    INSERT INTO auth_sessions VALUES('old',1,1,200);
    INSERT INTO documents(project_id,content,source,embedding) VALUES(1,'recent','upload',X'000102');`);
  const before=readFileSync(db.name+"-wal");
  const result=await verifiedCopy(db.name,"backup");
  const original=new Database(result.backup,{readonly:true,fileMustExist:true});
  const restored=new Database(result.restore,{readonly:true,fileMustExist:true});
  try{
    assert.equal(original.prepare("SELECT token_hash FROM auth_sessions").pluck().get(),"old");
    assert.equal(restored.prepare("SELECT count(*) FROM auth_sessions").pluck().get(),0);
    assert.equal(restored.prepare("SELECT encrypted FROM github_accounts").pluck().get(),"grant");
    assert.equal(restored.prepare("SELECT jira_token FROM projects").pluck().get(),"private");
    assert.deepEqual(restored.prepare("SELECT embedding FROM documents").pluck().get(),Buffer.from([0,1,2]));
    assert.ok(existsSync(result.backup+".sha256"));
    await assert.rejects(verifiedCopy(db.name,"backup"),/EEXIST/);
    assert.deepEqual(readFileSync(db.name+"-wal"),before);
  }finally{original.close();restored.close();}
});
