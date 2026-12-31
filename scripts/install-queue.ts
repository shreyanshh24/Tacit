import {execFileSync} from "node:child_process";
import {mkdirSync,readFileSync,writeFileSync} from "node:fs";
import {createHash} from "node:crypto";
import {Client} from "pg";
import {databaseMode} from "../lib/databaseMode";
import {manifest,verifyManifest} from "./vectorCutover";

async function migrate(){
  if(databaseMode()!=="postgres"||readFileSync(".tacit-local/vector","utf8").trim()!=="exact")
    throw Error("Expected local pgvector installation");
  const db=new Client({host:"127.0.0.1",port:55433,database:"tacit",user:"postgres",
    password:readFileSync(".tacit-local/admin","utf8").trim(),connectionTimeoutMillis:5000});
  await db.connect();
  try{
    await db.query("BEGIN");
    await db.query("SET LOCAL lock_timeout='3s'");
    await db.query("SELECT pg_advisory_xact_lock(34001)");
    const {rows:[schema]}=await db.query("SELECT to_regclass('tacit_full.agent_jobs') AS jobs,to_regclass('tacit_full.agent_retries') AS retries,to_regclass('tacit_full.agent_workers') AS workers");
    if(schema.jobs&&schema.retries&&schema.workers){
      console.log("Queue tables already exist. No changes made.");
      return;
    }
    const cli=process.platform==="win32"?["wsl.exe","-d","Ubuntu","-u","root","--","docker"]:["docker"];
    const container="tacit-vector-postgres-1";
    const run=(command:string[],input?:Buffer)=>execFileSync(cli[0],[...cli.slice(1),"exec","-i",container,...command],
      {input,maxBuffer:256*1024*1024,stdio:["pipe","pipe","pipe"]});
    const system=(await db.query("SELECT system_identifier FROM pg_control_system()")).rows[0].system_identifier;
    if(run(["psql","-U","postgres","-d","tacit","-Atc","SELECT system_identifier FROM pg_control_system()"]).toString().trim()!==String(system))
      throw Error("Backup source mismatch");
    const before=await manifest(db);
    const dump=run(["pg_dump","-U","postgres","-d","tacit","-Fc"]);
    const folder=".tacit-local/backups/"+new Date().toISOString().replaceAll(":","-");
    mkdirSync(folder,{mode:0o700});
    const file=folder+"/tacit.dump";
    writeFileSync(file,dump,{flag:"wx",mode:0o600});
    const saved=readFileSync(file);
    if(!saved.equals(dump)||!run(["pg_restore","--list"],saved).includes("TABLE DATA tacit_full agent_runs "))
      throw Error("Invalid archive");
    writeFileSync(file+".sha256",createHash("sha256").update(saved).digest("hex")+"\n",{flag:"wx"});
    console.log("Pre-queue archive saved and catalog checked",file);
    if(!schema.jobs) await db.query(readFileSync("scripts/postgres-queue.sql","utf8"));
    await db.query(readFileSync("scripts/postgres-queue-controls.sql","utf8"));
    await db.query("GRANT SELECT,INSERT,UPDATE,DELETE ON tacit_full.agent_jobs,tacit_full.agent_workers,tacit_full.agent_retries TO tacit_app");
    const after=await manifest(db);
    for(const name of ["agent_workers","agent_retries",...(!schema.jobs?["agent_jobs"]:[])]){
      if(after[name].length) throw Error("Unexpected queue records");
      delete after[name];
    }
    verifyManifest(before,after);
    await db.query("SET LOCAL ROLE tacit_app");
    await db.query("SELECT run_id FROM tacit_full.agent_jobs LIMIT 1");
    await db.query("COMMIT");
    console.log("Queue installed. Original tables and sequences matched:",Object.keys(before).length);
  }finally{await db.end();} // PostgreSQL rolls back an uncommitted transaction on disconnect.
}
migrate().catch(e=>{console.error("Queue migration failed",e.code??e.name);process.exitCode=1;});
