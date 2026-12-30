import Database from "better-sqlite3";
import {createHash} from "node:crypto";
import {existsSync,createReadStream,mkdirSync,realpathSync} from "node:fs";
import {isDeepStrictEqual} from "node:util";
import {join,resolve} from "node:path";
import {createRequire} from "node:module";
import {startPostgres} from "./postgres.mjs";

const require=createRequire(import.meta.url);
const {withSnapshot}=require("../scripts/cutoverSnapshot.ts");
const {copyFull}=require("../scripts/postgresCore.ts");
const {auditSnapshot}=require("../scripts/snapshotAudit.ts");
const source=resolve("data/tacit.db");
const root=process.cwd();
let phase="source verification";
function check(ok){if(!ok) throw Error("Cutover gate failed");}

async function fingerprint(){
  const hashes=[];
  for(const file of [source,source+"-wal"]){
    if(!existsSync(file)){hashes.push(null);continue;}
    const hash=createHash("sha256");
    for await(const chunk of createReadStream(file)) hash.update(chunk);
    hashes.push(hash.digest("hex"));
  }
  return hashes;
}

async function rehearse(dir){
  const baseline=join(dir,"baseline.db");
  const rollback=join(dir,"data","tacit.db");
  const read=file=>new Database(file,{readonly:true,fileMustExist:true});
  phase="isolated PostgreSQL import";
  const instance=await startPostgres(null,client=>copyFull(baseline,client));
  let pool,sqlite;
  try{
    async function compare(file){
      const db=read(file);
      try{
        db.exec("BEGIN");
        const report=await instance.compare(pg=>auditSnapshot(db,pg));
        if(report.issues.length) console.log("Audit findings",report.issues);
        return report;
      }finally{db.close();}
    }
    phase="full comparison before cutover";
    const initial=await compare(baseline);
    check(initial.issues.length===0);
    console.log("Matched",initial.checked,"rows across",initial.tables,"tables after credential removal");
    const frozen=read(baseline);
    let scope;
    try{
      scope=frozen.prepare(`SELECT p.id AS projectId,p.team_id AS teamId,m.id AS memberId
        FROM projects p JOIN members m ON m.team_id=p.team_id
        ORDER BY (m.id=p.owner_member_id) DESC,p.id,m.id LIMIT 1`).get();
      check(scope);
      mkdirSync(join(dir,"data"));
      await frozen.backup(rollback);
    }finally{frozen.close();}
    phase="read-only rollback checkpoint";
    check(!(await compare(rollback)).issues.length);
    console.log("Pre-write fallback copy matches PostgreSQL");

    // Load the application only after moving into the private directory.
    process.chdir(dir);
    Object.assign(process.env,instance.config);
    const {workspaceDb}=require("../lib/workspaceDb.ts");
    const {rehearsal}=require("../lib/postgresPrimary.ts");
    pool=rehearsal();
    const pg=workspaceDb();
    phase="PostgreSQL primary write";
    const projects=await pg.projects(scope.teamId);
    check(projects.some(p=>p.id===scope.projectId));
    const id=await pg.createConversation(scope);
    const history=await pg.conversations(scope);
    check(history.some(row=>row.id===id));
    // No app server, agents or concurrent writers exist in this private run.
    await pool.end();
    pool=undefined;
    phase="stale rollback rejection";
    const drift=await compare(rollback);
    check(isDeepStrictEqual(drift.issues.sort(),["chat_conversations: data mismatch","chat_conversations: sequence ahead"]));
    console.log("Blocked stale fallback after a committed PostgreSQL conversation");

    // Only this known probe is eligible for replay. No generic reverse sync.
    phase="reconcile one known probe";
    const row=await instance.compare(async client=>(await client.query(
      "SELECT id,project_id,member_id,title,created_at FROM tacit_full.chat_conversations WHERE id=$1",[id])).rows[0]);
    check(Number(row.project_id)===scope.projectId && Number(row.member_id)===scope.memberId && row.title==="New chat");
    const candidate=new Database(rollback,{fileMustExist:true});
    try{
      candidate.prepare("INSERT INTO chat_conversations(id,project_id,member_id,title,created_at) VALUES(?,?,?,?,?)")
        .run(id,scope.projectId,scope.memberId,row.title,row.created_at);
    }finally{candidate.close();}
    check(!(await compare(rollback)).issues.length);
    phase="SQLite restart and full comparison";
    process.env.TACIT_DB_MODE="sqlite";
    check(realpathSync(process.cwd())===realpathSync(dir) && !globalThis.__tacitDb);
    sqlite=require("../lib/db.ts").getDb();
    check(realpathSync(sqlite.name)===realpathSync(rollback));
    const local=workspaceDb();
    check(isDeepStrictEqual(await local.projects(scope.teamId),projects));
    check(isDeepStrictEqual(await local.conversations(scope),history));
    check(!(await compare(rollback)).issues.length);
    phase="post-rollback write";
    const next=await local.createConversation(scope);
    check(next>id && (await local.conversations(scope)).some(row=>row.id===next));
    console.log("Reconciled probe, matched all tables, switched to SQLite and verified a new independent write");
  }finally{
    process.chdir(root);
    try{sqlite?.close();await pool?.end();}finally{await instance.stop();}
  }
}

try{
  const before=await fingerprint();
  try{
    phase="SQLite online backup";
    await withSnapshot(source,rehearse);
  }finally{
    if(!isDeepStrictEqual(before,await fingerprint())){
      phase="original database changed during rehearsal, check for concurrent writers";
      throw Error("Source drift");
    }
    console.log("Original SQLite file and WAL hashes unchanged");
  }
  console.log("PASS isolated cutover and rollback");
}catch(error){
  // Do not print SQL parameters, row values or database errors from real data.
  console.error("Cutover rehearsal failed during",phase,/^[A-Z0-9_]+$/.test(error.code)?error.code:"");
  process.exitCode=1;
}
