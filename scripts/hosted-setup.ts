import {readFileSync} from "node:fs";
import {pathToFileURL} from "node:url";
import {Client} from "pg";
import {connectionString,databaseSsl,hosted,hostedDatabaseUrl} from "../lib/hosted";

const FILES=["core","full","queue","queue-controls","team"];
const VECTOR=["vector","vector-sync"];
const EXPECTED=["projects","documents","agent_jobs","agent_retries","project_access","project_invites","document_vectors"];

/** Create Tacit's tables in an empty cloud database. Never changes existing ones. */
export async function setupHosted(db:Client,{vector=true}={}){
  await db.query("BEGIN");
  try{
    await db.query("SELECT pg_advisory_xact_lock(34003)");
    const {rows}=await db.query("SELECT tablename FROM pg_tables WHERE schemaname='tacit_full'");
    if(rows.length){
      const have=new Set(rows.map(r=>r.tablename));
      const missing=EXPECTED.filter(t=>!have.has(t) && (vector || t!=="document_vectors"));
      if(missing.length) throw Error("The database is missing tables: "+missing.join(", "));
      await db.query("ROLLBACK");
      return "unchanged";
    }
    await db.query("SET LOCAL search_path TO public,pg_catalog");
    for(const name of FILES) await db.query(readFileSync(`scripts/postgres-${name}.sql`,"utf8").replaceAll("tacit_core","tacit_full"));
    await db.query("SET LOCAL search_path TO tacit_full,public,pg_catalog");
    if(vector) for(const name of VECTOR) await db.query(readFileSync(`scripts/postgres-${name}.sql`,"utf8"));
    await db.query("COMMIT");
    return "created";
  }catch(error){await db.query("ROLLBACK");throw error;}
}

async function main(){
  if(!hosted()) throw Error("Set TACIT_DB_MODE=hosted first");
  // Table changes need a direct connection. Neon calls it DATABASE_URL_UNPOOLED.
  const url=hostedDatabaseUrl({DATABASE_URL:process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL});
  const db=new Client({connectionString:connectionString(url),ssl:databaseSsl(url),connectionTimeoutMillis:20000});
  await db.connect();
  try{console.log("Tacit database:",await setupHosted(db));}finally{await db.end();}
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href)
  main().catch(e=>{console.error("Database setup failed.",e.message);process.exitCode=1;});
