import {execFileSync} from "node:child_process";
import {existsSync,mkdirSync,readFileSync,writeFileSync} from "node:fs";
import {createHash} from "node:crypto";
import {setTimeout as delay} from "node:timers/promises";
import {Client} from "pg";
import {databaseMode} from "../lib/databaseMode";
import {postgresMemory} from "../lib/memoryStore";
import {requireProjectId} from "../lib/projectScope";
import {decodeEmbedding} from "../lib/embeddings";
import {refreshVectors} from "./refreshVectors";
import {verifyRanking} from "./vectorSnapshot";
import {manifest,verifyManifest} from "./vectorCutover";

const dir=".tacit-local/";
const marker=dir+"vector";
const stage="tacit-vector-stage";
const source="tacit-primary-postgres-1";
const cli=process.platform==="win32"?["wsl.exe","-d","Ubuntu","-u","root","--","docker"]:["docker"];
function docker(args:string[],input?:Buffer){
  return execFileSync(cli[0],[...cli.slice(1),...args],{input,maxBuffer:256*1024*1024,stdio:["pipe","pipe","pipe"]});
}
function compose(file:string,...args:string[]){
  return docker(["compose","--env-file","/dev/null","-f","compose."+file+".yaml",...args]);
}
function secret(name:string){
  const value=readFileSync(dir+name,"utf8").trim();
  if(!/^[a-f0-9]{64}$/.test(value)) throw Error("Invalid credentials");
  return value;
}
async function connect(port:number,app=false){
  const client=new Client({host:"127.0.0.1",port,database:"tacit",user:app?"tacit_app":"postgres",
    password:secret(app?"app":"admin"),connectionTimeoutMillis:4000});
  await client.connect();
  return client;
}
async function verifySearch(port:number){
  const db=await connect(port,true);
  try{
    const {rows}=await db.query("SELECT id FROM tacit_full.projects");
    const {rows:docs}=await db.query(`SELECT embedding_blob,embedding_text FROM tacit_full.documents
      WHERE quarantined_at IS NULL AND source_deleted_at IS NULL AND superseded_at IS NULL
      AND (embedding_blob IS NOT NULL OR embedding_text IS NOT NULL)`);
    const {rowCount}=await db.query("SELECT document_id FROM tacit_full.document_vectors");
    if(!docs.length||docs.length!==rowCount) throw Error("Incomplete coverage");
    const baseline=postgresMemory(db);
    let calls=0;
    const exact=postgresMemory({query:(sql,args)=>{calls++;return db.query(sql,args);}},undefined,"exact");
    for(const project of rows) for(const doc of docs){
      const v=decodeEmbedding(doc.embedding_blob??doc.embedding_text);
      if(!v) throw Error("Missing vector");
      const pid=requireProjectId(Number(project.id));
      const expected=await baseline.search(pid,v,8);
      calls=0;
      const hits=await exact.search(pid,v,8);
      verifyRanking(expected,hits,calls);
    }
    await db.query("BEGIN");
    try{
      const {rows:[sample]}=await db.query("SELECT document_id FROM tacit_full.document_vectors LIMIT 1");
      await db.query("UPDATE tacit_full.documents SET quarantined_at='probe' WHERE id=$1",[sample.document_id]);
      if((await db.query("SELECT 1 FROM tacit_full.document_vectors WHERE document_id=$1",[sample.document_id])).rowCount)
        throw Error("Trigger did not remove vector");
      await db.query("UPDATE tacit_full.documents SET quarantined_at=NULL WHERE id=$1",[sample.document_id]);
      if(!(await db.query("SELECT 1 FROM tacit_full.document_vectors WHERE document_id=$1",[sample.document_id])).rowCount)
        throw Error("Trigger did not restore vector");
    }finally{await db.query("ROLLBACK");}
    console.log("Verified search, Node fallback and trigger rollback",{vectors:rowCount,comparisons:docs.length*rows.length});
  }finally{await db.end();}
}

let phase="preflight";
async function prepare(){
  if(docker(["volume","ls","-q"]).toString().split(/\s+/).includes("tacit-vector_vector_data")) throw Error("Target already exists");
  const old=await connect(55433);
  try{
    await old.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const before=await manifest(old);
    await old.query("ROLLBACK");
    phase="backup";
    const folder=dir+"backups/"+new Date().toISOString().replaceAll(":","-");
    mkdirSync(folder,{mode:0o700});
    const file=folder+"/tacit.dump";
    const dump=docker(["exec",source,"pg_dump","-U","postgres","-d","tacit","-Fc"]);
    if(dump.subarray(0,5).toString()!=="PGDMP") throw Error("Invalid dump");
    writeFileSync(file,dump,{flag:"wx",mode:0o600});
    const bytes=readFileSync(file);
    if(!bytes.equals(dump)) throw Error("Backup mismatch");
    writeFileSync(file+".sha256",createHash("sha256").update(bytes).digest("hex")+"\n",{flag:"wx"});
    console.log("Backup saved",file,bytes.length,"bytes");
    phase="isolated startup";
    compose("vector","run","-d","--rm","--no-deps","--name",stage,"-p","127.0.0.1:55434:5432","postgres");
    for(let i=0;i<60;i++){
      if(docker(["inspect","--format","{{.State.Health.Status}}",stage]).toString().trim()==="healthy") break;
      await delay(500);
    }
    const db=await connect(55434);
    try{
      phase="restore";
      await db.query("CREATE ROLE tacit_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE PASSWORD '"+secret("app")+"'");
      await db.query("REVOKE ALL ON DATABASE tacit FROM PUBLIC; GRANT CONNECT ON DATABASE tacit TO tacit_app; REVOKE CREATE ON SCHEMA public FROM PUBLIC");
      docker(["exec","-i",stage,"pg_restore","--exit-on-error","--single-transaction","-U","postgres","-d","tacit"],bytes);
      phase="restored data comparison";
      verifyManifest(before,await manifest(db));
      console.log("Restored and matched",Object.keys(before).length,"tables and sequences");
      phase="vector schema";
      await db.query("BEGIN");
      await db.query(readFileSync("scripts/postgres-vector.sql","utf8"));
      await db.query(readFileSync("scripts/postgres-vector-sync.sql","utf8"));
      await db.query("GRANT SELECT,INSERT,UPDATE,DELETE ON tacit_full.document_vectors TO tacit_app");
      for(const row of (await db.query("SELECT id FROM tacit_full.projects")).rows){
        const result=await refreshVectors(db,requireProjectId(Number(row.id)));
        if(result.skipped) throw Error("Unconverted embedding");
      }
      await db.query("COMMIT");
      phase="search verification";
      await verifySearch(55434);
      verifyManifest(before,await manifest(db,true));
      verifyManifest(before,await manifest(old));
      console.log("Verified original and upgraded data. Primary still unchanged.");
    }finally{await db.end();}
  }finally{await old.end();}
}
async function switchPrimary(){
  phase="final checks";
  await verifySearch(55434);
  const candidate=await connect(55434);
  let before:Awaited<ReturnType<typeof manifest>>;
  try{
    before=await manifest(candidate,true);
    if((await candidate.query("SELECT 1 FROM pg_roles WHERE rolname='tacit_app' AND (rolsuper OR rolcreatedb OR rolcreaterole OR has_schema_privilege(rolname,'tacit_full','CREATE') OR has_table_privilege(rolname,'tacit_full.unassigned_documents','SELECT'))")).rowCount)
      throw Error("Unsafe application privileges");
  }finally{await candidate.end();}
  const old=await connect(55433);
  old.on("error",()=>{}); // Expected disconnect during shutdown while holding locks.
  try{
    phase="write barrier";
    await old.query("BEGIN");
    const tables=(await old.query("SELECT tablename FROM pg_tables WHERE schemaname='tacit_full'")).rows;
    const names=tables.map(row=>{
      if(!/^[a-z_][a-z0-9_]*$/.test(row.tablename)) throw Error("Unexpected table");
      return "tacit_full."+row.tablename;
    });
    await old.query("LOCK TABLE "+names.join(",")+" IN ACCESS EXCLUSIVE MODE NOWAIT");
    if((await old.query("SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid() AND backend_type='client backend'")).rowCount)
      throw Error("Other active connections");
    verifyManifest(before,await manifest(old));
    phase="service handoff";
    const guard=await connect(55434);
    try{
      await guard.query("ALTER ROLE tacit_app NOLOGIN");
      if((await guard.query("SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid() AND backend_type='client backend'")).rowCount)
        throw Error("Candidate in use");
      verifyManifest(before,await manifest(guard,true));
    }catch(error){
      await guard.query("ALTER ROLE tacit_app LOGIN");
      throw error;
    }finally{await guard.end();}
    docker(["stop",stage]);
    try{
      compose("primary","stop","postgres");
      compose("vector","up","-d","--wait","postgres");
      phase="volume verification";
      const live=await connect(55433);
      try{
        verifyManifest(before,await manifest(live,true));
        await live.query("SELECT embedding <=> embedding FROM tacit_full.document_vectors LIMIT 1");
        writeFileSync(marker,"exact\n",{flag:"wx",mode:0o600});
      }finally{await live.end();}
    }catch(error){
      if(!existsSync(marker)){
        compose("vector","stop","postgres");
        compose("primary","up","-d","--wait","postgres");
      }
      throw error;
    }
  }finally{await old.end();}
  phase="enable application";
  const admin=await connect(55433);
  try{await admin.query("ALTER ROLE tacit_app LOGIN");}finally{await admin.end();}
  phase="live check";
  await verifySearch(55433);
  console.log("pgvector primary enabled on port 55433. Original volume preserved.");
}

async function main(){
  if(databaseMode()!=="postgres"||existsSync(marker)) throw Error("Unexpected local state");
  if(process.argv[2]==="prepare") return prepare();
  if(process.argv[2]==="switch") return switchPrimary();
  throw Error("Unknown action");
}
main().catch(error=>{
  console.error("Cutover stopped at",phase,error.code??error.name,error.stack?.split("\n").find((s:string)=>s.trim().startsWith("at ")&&s.includes("promote-vector.ts")));
  process.exitCode=1;
});
