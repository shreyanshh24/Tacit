import Database from "better-sqlite3";
import {Client,Pool} from "pg";
import {randomBytes} from "node:crypto";
import {existsSync,readFileSync,writeFileSync,renameSync,mkdirSync,unlinkSync} from "node:fs";
import {join} from "node:path";
import {verifiedCopy,checksum} from "./verifiedCopy";
import {copyFull} from "./postgresCore";
import {auditSnapshot} from "./snapshotAudit";
import {compareStores} from "./compareStores";

const local=".tacit-local";
const source="data/tacit.db";
const config={host:"127.0.0.1",port:55433,database:"tacit",connectionTimeoutMillis:5000};
let phase="preflight";

function credential(name:string){
  const value=readFileSync(join(local,name),"utf8").trim();
  if(!/^[a-f0-9]{64}$/.test(value)) throw Error("Invalid local secret");
  return value;
}
async function fingerprint(){
  return await checksum(source)+":"+(existsSync(source+"-wal")?await checksum(source+"-wal"):"");
}

async function promote(){
  if(process.argv[2]!=="--apply-local" || process.env.TACIT_DB_MODE ||
     existsSync(join(local,"primary")) || existsSync(join(local,"app"))) throw Error("Refusing promotion");
  const admin=new Client({...config,user:"postgres",password:credential("admin")});
  await admin.connect();
  try{
    const {rows:[lock]}=await admin.query("SELECT pg_try_advisory_lock(3208) AS acquired");
    if(!lock.acquired) throw Error("Promotion already running");
    const watcher=new Database(source,{readonly:true,fileMustExist:true});
    try{
      const version=watcher.pragma("data_version",{simple:true});
      const before=await fingerprint();
      if(watcher.prepare("SELECT 1 FROM agent_runs WHERE status='running' LIMIT 1").get()) throw Error("Active run");
      phase="verified backup";
      const backups=join(local,"backups");
      mkdirSync(backups,{recursive:true,mode:0o700});
      const directory=join(backups,new Date().toISOString().replace(/[:.]/g,"-"));
      const {backup,restore,digest}=await verifiedCopy(source,directory);
      console.log("Restored and verified backup",backup);
      try{
        phase="PostgreSQL import";
        const {rows:[existing]}=await admin.query("SELECT to_regnamespace('tacit_full') IS NOT NULL AS present");
        // A retry may validate a previous attempt but must never overwrite it.
        if(!existing.present) await copyFull(restore,admin);
        phase="full comparison";
        const copy=new Database(restore,{readonly:true,fileMustExist:true});
        try{
          await admin.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
          const audit=await auditSnapshot(copy,admin);
          console.log("Primary audit",audit);
          if(audit.issues.length) throw Error("Data mismatch");
        }finally{copy.close();await admin.query("ROLLBACK");}
        phase="application role";
        const pending=join(local,"app.pending");
        const {rows:roles}=await admin.query("SELECT 1 FROM pg_roles WHERE rolname='tacit_app'");
        if(!roles.length && !existsSync(pending)) writeFileSync(pending,randomBytes(32).toString("hex"),{flag:"wx",mode:0o600});
        const password=credential("app.pending");
        await admin.query("BEGIN");
        try{
          if(!roles.length) await admin.query("CREATE ROLE tacit_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE PASSWORD '"+password+"'");
          await admin.query(`REVOKE ALL ON DATABASE tacit FROM PUBLIC;
            GRANT CONNECT ON DATABASE tacit TO tacit_app;
            REVOKE CREATE ON SCHEMA public FROM PUBLIC;
            GRANT USAGE ON SCHEMA tacit_full TO tacit_app;
            GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA tacit_full TO tacit_app;
            REVOKE ALL ON tacit_full.unassigned_documents FROM tacit_app;
            GRANT USAGE ON ALL SEQUENCES IN SCHEMA tacit_full TO tacit_app`);
          await admin.query("COMMIT");
        }catch(error){await admin.query("ROLLBACK");throw error;}
        phase="application verification";
        const pool=new Pool({...config,user:"tacit_app",password,max:2});
        try{
          await compareStores(restore,pool);
          const app=await pool.connect();
          try{
            await app.query("BEGIN");
            const probe=await app.query("INSERT INTO tacit_full.login_challenges(browser_hash,nonce,expires_at) VALUES($1,'probe',0) RETURNING expires_at",[randomBytes(32).toString("hex")]);
            if(probe.rowCount!==1) throw Error("Write failed");
          }finally{await app.query("ROLLBACK");app.release();}
        }finally{await pool.end();}
        phase="source stability check";
        if(await checksum(backup)!==digest || await fingerprint()!==before || watcher.pragma("data_version",{simple:true})!==version)
          throw Error("SQLite or backup changed");
        phase="activation";
        renameSync(pending,join(local,"app"));
        writeFileSync(join(local,"primary"),"postgres\n",{flag:"wx",mode:0o600});
        console.log("Activated PostgreSQL. Original SQLite file and WAL hashes unchanged.");
      }finally{
        for(const suffix of ["-wal","-shm",""]) if(existsSync(restore+suffix)) unlinkSync(restore+suffix);
      }
    }finally{watcher.close();}
  }finally{await admin.end();}
}
promote().catch(error=>{
  console.error("Promotion stopped during",phase,/^[A-Z0-9_]+$/.test(error.code)?error.code:"");
  process.exitCode=1;
});
