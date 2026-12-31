import {execFileSync} from "node:child_process";
import {mkdirSync,readFileSync,writeFileSync} from "node:fs";
import {createHash} from "node:crypto";
import {pathToFileURL} from "node:url";
import {Client} from "pg";
import {databaseMode} from "../lib/databaseMode";
import {manifest,verifyManifest} from "./vectorCutover";

export const TEAM_TABLES=["guest_members","profiles","project_access","project_codes","project_invites","project_requests"];

/** Adds the team tables inside the caller's transaction and proves nothing else changed. */
export async function installTeam(db:Client,backup:()=>Promise<void>|void){
  await db.query("SET LOCAL lock_timeout='3s'");
  await db.query("SELECT pg_advisory_xact_lock(34002)");
  const {rows}=await db.query("SELECT tablename FROM pg_tables WHERE schemaname='tacit_full' AND tablename=ANY($1)",[TEAM_TABLES]);
  if(rows.length===TEAM_TABLES.length) return 0;
  if(rows.length) throw Error("Some team tables already exist");
  const before=await manifest(db);
  await backup();
  await db.query(readFileSync("scripts/postgres-team.sql","utf8"));
  await db.query("GRANT SELECT,INSERT,UPDATE,DELETE ON "+TEAM_TABLES.map(t=>"tacit_full."+t).join(",")+" TO tacit_app");
  const after=await manifest(db);
  for(const name of TEAM_TABLES){
    if(after[name]?.length!==0) throw Error("Unexpected team records");
    delete after[name];
  }
  verifyManifest(before,after);
  await db.query("SET LOCAL ROLE tacit_app");
  for(const name of TEAM_TABLES) await db.query("SELECT 1 FROM tacit_full."+name+" LIMIT 1");
  await db.query("RESET ROLE");
  return Object.keys(before).length;
}

async function main(){
  if(databaseMode()!=="postgres" || readFileSync(".tacit-local/vector","utf8").trim()!=="exact")
    throw Error("Expected the local PostgreSQL installation");
  const db=new Client({host:"127.0.0.1",port:55433,database:"tacit",user:"postgres",
    password:readFileSync(".tacit-local/admin","utf8").trim(),connectionTimeoutMillis:5000});
  await db.connect();
  try{
    await db.query("BEGIN");
    const checked=await installTeam(db,async()=>{
      const cli=process.platform==="win32"?["wsl.exe","-d","Ubuntu","-u","root","--","docker"]:["docker"];
      const run=(command:string[],input?:Buffer)=>execFileSync(cli[0],[...cli.slice(1),"exec","-i","tacit-vector-postgres-1",...command],
        {input,maxBuffer:256*1024*1024,stdio:["pipe","pipe","pipe"]});
      const identity="SELECT system_identifier FROM pg_control_system()";
      const system=(await db.query(identity)).rows[0].system_identifier;
      if(run(["psql","-U","postgres","-d","tacit","-Atc",identity]).toString().trim()!==String(system))
        throw Error("Backup source mismatch");
      const folder=".tacit-local/backups/"+new Date().toISOString().replaceAll(":","-");
      mkdirSync(folder,{recursive:true,mode:0o700});
      const file=folder+"/tacit.dump";
      writeFileSync(file,run(["pg_dump","-U","postgres","-d","tacit","-Fc"]),{flag:"wx",mode:0o600});
      const saved=readFileSync(file);
      if(!run(["pg_restore","--list"],saved).includes("TABLE DATA tacit_full projects ")) throw Error("Invalid backup");
      writeFileSync(file+".sha256",createHash("sha256").update(saved).digest("hex")+"\n",{flag:"wx"});
      console.log("Backup saved and checked:",file);
    });
    await db.query("COMMIT");
    console.log(checked?"Team tables added. Your existing "+checked+" tables and counters are unchanged.":"Team tables already exist. No changes made.");
  }finally{await db.end();} // PostgreSQL rolls back an uncommitted transaction on disconnect.
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href)
  main().catch(e=>{console.error("Team update failed. Nothing was changed.",e.code??e.message);process.exitCode=1;});
