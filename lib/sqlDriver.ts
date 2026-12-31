import type Database from "better-sqlite3";
import {id,type PgExecutor} from "./database";
export type Row = Record<string,unknown>;
export const sql = (text:string,...args:unknown[])=>({text,args});
export type Statement = ReturnType<typeof sql>;
export type Steps<T> = Generator<Statement,T,Row[]>;
export type Run = <T>(steps:Steps<T>)=>Promise<T>;

// A transaction yields one parameterized statement at a time. SQLite must
// finish every step synchronously before its transaction callback returns.
// PostgreSQL awaits the same steps on one checked-out connection.
export function sqliteDriver(db:Database.Database) {
  function query({text,args}:Statement) {
    const stmt=db.prepare(text.replaceAll("@.",""));
    if(stmt.reader) return stmt.all(...args) as Row[];
    stmt.run(...args);
    return [];
  }
  const runSync=<T>(steps:Steps<T>)=>db.transaction(()=>{
    let step=steps.next();
    while(!step.done) step=steps.next(query(step.value));
    return step.value;
  }).immediate();
  const run:Run=async steps=>runSync(steps);
  return {query:async (stmt:Statement)=>query(stmt),run,runSync,querySync:query};
}

export type Transaction = <T>(work:(client:PgExecutor)=>Promise<T>)=>Promise<T>;
export function postgresDriver(pg:PgExecutor,transaction?:Transaction) {
  async function query(client:PgExecutor,{text,args}:Statement) {
    let n=0;
    const statement=text.replaceAll("@.","tacit_full.").replace(/\?/g,()=>"$"+(++n));
    const {rows}=await client.query(statement,args);
    for(const row of rows) for(const key of Object.keys(row)) {
      if(key==="enabled" && row[key]!=null) row[key]=Number(row[key]);
      if((key==="id" || key==="reviewed_by" || key.endsWith("_id") && key!=="source_id") && row[key]!=null) row[key]=id(row[key]);
    }
    return rows;
  }
  const run:Run=async steps=>{
    if(!transaction) throw Error("A pinned PostgreSQL transaction is required");
    return transaction(async client=>{
      let step=steps.next();
      while(!step.done) step=steps.next(await query(client,step.value));
      return step.value;
    });
  };
  return {query:(stmt:Statement)=>query(pg,stmt),run};
}
