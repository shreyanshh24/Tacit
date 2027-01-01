import {databaseMode,usingPostgres,primaryRanking} from "./databaseMode";
import {pinned,primaryPool} from "./postgresPrimary";
import {sqliteFeatures,postgresFeatures} from "./featureStore";
import {sqliteTeams,postgresTeams} from "./teamStore";
import {postgresAccessRules} from "./accessStore";
import {RetrievalPool} from "./retrievalPool";
import { readFileSync } from "node:fs";
import { Pool } from "pg";
import {sqliteOperations,postgresOperations} from "./operationsStore";
import {sqliteDecisions,postgresDecisions} from "./decisionStore";
import { sqliteMemory,postgresMemory } from "./memoryStore";
import { getDb } from "./db";
import { postgresAccess, sqliteAccess } from './authChatStore';
import { verified, postgresStore, selectStore, sqliteStore, VerificationError } from "./database";

const globalDb = globalThis as typeof globalThis & { __tacitReadPool?: Pool };

// Phase 3.2D uses only the existing local Docker instance. No arbitrary
// connection URL, credentials in browser code, or connection per HTTP request.
export function openVerificationPool() {
  const password=readFileSync(".env.pg-migrate","utf8").trim();
  if(!/^[a-f0-9]{64}$/.test(password)) throw Error("Invalid local database configuration");
  const pool=new Pool({
    host:"127.0.0.1",port:55432,database:"tacit_stage",user:"tacit_migrator",password,
    options:"-c default_transaction_read_only=on",
    max:4, idleTimeoutMillis:10000, connectionTimeoutMillis:3000,
    statement_timeout:4000, query_timeout:5000, allowExitOnIdle:true,
  });
  pool.on("error",()=>console.warn("PostgreSQL verification connection closed"));
  return pool;
}

export function workspaceDb() {
  if(usingPostgres()){
    const pool=primaryPool();
    return postgresStore(pool);
  }
  const mode=databaseMode();
  if(mode!=="sqlite" && mode!=="verify-postgres") {
    throw new VerificationError("Invalid TACIT_DB_MODE");
  }
  const sqlite=sqliteStore(getDb());
  if(mode==="sqlite") return sqlite;
  try {
    globalDb.__tacitReadPool ??= openVerificationPool();
    return selectStore(mode,sqlite,postgresStore(globalDb.__tacitReadPool));
  } catch {
    throw new VerificationError("PostgreSQL unavailable");
  }
}

export function databaseError(error:unknown) {
  if (!(error instanceof VerificationError)) throw error;
  console.warn("[tacit] database verification:",error.message);
  return Response.json({error:"Database verification failed. Check server configuration and snapshot freshness."},
    {status:503,headers:{"Cache-Control":"no-store"}});
}

// A migrated snapshot cannot grant access or receive live writes.
export function liveDb() {
  if(usingPostgres()){
    const pool=primaryPool();
    return postgresAccess(pool,pinned(pool));
  }
  const mode=databaseMode();
  if(mode!=="sqlite" && mode!=="verify-postgres") throw new VerificationError("Invalid TACIT_DB_MODE");
  return sqliteAccess(getDb());
}

export async function chatHistory(...args:Parameters<ReturnType<typeof liveDb>["history"]>) {
  const read=()=>liveDb().history(...args);
  if(databaseMode()!=="verify-postgres") return read();
  return verified(read,()=>postgresAccess(globalDb.__tacitReadPool ??= openVerificationPool()).history(...args));
}

export function memoryDb(){
  if(usingPostgres()){
    const pool=primaryPool();
    return postgresMemory(pool,pinned(pool),primaryRanking());
  }
  const mode=databaseMode();
  if(mode!=="sqlite" && mode!=="verify-postgres") throw new VerificationError("Invalid TACIT_DB_MODE");
  const local=sqliteMemory(getDb());
  const remote=()=>postgresMemory(globalDb.__tacitReadPool ??= openVerificationPool());
  function compare<A extends unknown[],T>(read:(...args:A)=>Promise<T>,other:(...args:A)=>Promise<T>){
    return (...args:A)=>mode==="sqlite"?read(...args):verified(()=>read(...args),()=>other(...args));
  }
  return {
    ...local,
    versions:compare(local.versions,(...args)=>remote().versions(...args)),
    captures:compare(local.captures,(...args)=>remote().captures(...args)),
    lookup:compare(local.lookup,(...args)=>remote().lookup(...args)),
    extraction:compare(local.extraction,(...args)=>remote().extraction(...args)),
    search:compare(local.search,(...args)=>remote().search(...args)),
    workerSearch:compare(async(project:Parameters<typeof local.search>[0],vector:number[],limit:number,
      rank:()=>Promise<{id:number;score:number}[]>)=>local.hydrate(project,await rank()),
      (project,vector,limit)=>remote().search(project,vector,limit)),
  };
}

export function decisionDb(){
  if(usingPostgres()){
    const pool=primaryPool();
    return postgresDecisions(pool,pinned(pool));
  }
  const mode=databaseMode();
  if(mode!=="sqlite" && mode!=="verify-postgres") throw new VerificationError("Invalid TACIT_DB_MODE");
  const local=sqliteDecisions(getDb());
  const remote=()=>postgresDecisions(globalDb.__tacitReadPool ??= openVerificationPool());
  function compare<A extends unknown[],T>(read:(...args:A)=>Promise<T>,other:(...args:A)=>Promise<T>){
    return (...args:A)=>mode==="sqlite"?read(...args):verified(()=>read(...args),()=>other(...args));
  }
  const memory=compare(local.memory,(...args)=>remote().memory(...args));
  return {
    ...local,
    plan:(project:Parameters<typeof memory>[0],title:string,plan:string)=>local.plan(project,title,plan,memory),
    history:compare(local.history,(...args)=>remote().history(...args)),
    list:compare(local.list,(...args)=>remote().list(...args)),
    source:compare(local.source,(...args)=>remote().source(...args)),
    warnings:compare(local.warnings,(...args)=>remote().warnings(...args)),
    links:compare(local.links,(...args)=>remote().links(...args)),
    successors:compare(local.successors,(...args)=>remote().successors(...args)),
    tips:compare(local.tips,(...args)=>remote().tips(...args)),
    current:compare(local.current,(...args)=>remote().current(...args)),
    memory,
  };
}

// Only the primary can dispatch work, grant access or mutate state. Compare
// user-facing reads after authorization, never replay commands on a snapshot.
export function operationsDb(){
  if(usingPostgres()){
    const pool=primaryPool();
    return postgresOperations(pool,pinned(pool));
  }
  const mode=databaseMode();
  if(mode!=="sqlite" && mode!=="verify-postgres") throw new VerificationError("Invalid TACIT_DB_MODE");
  return sqliteOperations(getDb());
}

export function operationReads(){
  const live=operationsDb();
  const snapshot=()=>postgresOperations(globalDb.__tacitReadPool??=openVerificationPool());
  function read<A extends unknown[],T>(primary:(...args:A)=>T|Promise<T>,other:(...args:A)=>Promise<T>){
    return async (...args:A)=>databaseMode()==="verify-postgres"
      ?verified(async()=>primary(...args),()=>other(...args)):primary(...args);
  }
  return {
    latest:read(live.latest,(...args)=>snapshot().latest(...args)),
    agents:read(live.agents,(...args)=>snapshot().agents(...args)),
    runs:read(live.runs,(...args)=>snapshot().runs(...args)),
    run:read(live.run,(...args)=>snapshot().run(...args)),
    outcomes:read(live.outcomes,(...args)=>snapshot().outcomes(...args)),
    proposals:read(live.proposals,(...args)=>snapshot().proposals(...args)),
  };
}


// The verification snapshot never receives user writes or grants access.
export function featureDb(){
  if(usingPostgres()){
    const pool=primaryPool();
    return postgresFeatures(pool,pinned(pool));
  }
  return sqliteFeatures(getDb());
}

// Grants access, so it only ever uses the live database.
export function teamDb(){
  if(usingPostgres()){
    const pool=primaryPool();
    return postgresTeams(pool,pinned(pool));
  }
  return sqliteTeams(getDb());
}

// The public site's rules. A local installation has no such tables and never asks.
export function accessDb(){
  if(databaseMode()!=="hosted") throw new VerificationError("Only the public site has access rules");
  const pool=primaryPool();
  return postgresAccessRules(pool,pinned(pool));
}

let pool:RetrievalPool|undefined;
export function retrievalPool(){
  const db=getDb();
  return pool??=new RetrievalPool(db.name);
}
