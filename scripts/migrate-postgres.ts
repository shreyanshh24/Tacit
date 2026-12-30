import { resolve } from "node:path";
import Database from 'better-sqlite3';
import { randomUUID } from 'node:crypto';
import { copyCore, copyFull } from "./postgresCore";

async function main() {
  const source = resolve("data/tacit.db");
  const args = process.argv.slice(2);
  const full=args[0]==="--full";
  if(full) args.shift();
  const copy=full ? copyFull : copyCore;
  if (!args.length) {
    const { PGlite } = await import("@electric-sql/pglite");
    const pg = new PGlite();
    try {
      console.log("Verified in memory only",await copy(source,pg));
    } finally { await pg.close(); }
    return;
  }
  if (args.length !== 1 || args[0] !== "--apply-local") throw Error("Unknown migration mode");
  const url = new URL(process.env.TACIT_MIGRATION_URL ?? "");
  if (!["postgres:","postgresql:"].includes(url.protocol) ||
      !["127.0.0.1","[::1]"].includes(url.hostname) || url.search || url.hash ||
      !/^\/[a-zA-Z0-9_-]+$/.test(url.pathname)) throw Error("Expected a local PostgreSQL database");
  const { Client } = await import("pg");
  const pg = new Client({
    host:url.hostname.replace(/[\[\]]/g,""),port:Number(url.port || 5432),
    user:decodeURIComponent(url.username),password:decodeURIComponent(url.password),
    database:url.pathname.slice(1),connectionTimeoutMillis:5000,
  });
  try {
    await pg.connect();
    let snapshot=source;
    if(full) {
      snapshot=source+"-backup-"+randomUUID();
      const db=new Database(source,{readonly:true,fileMustExist:true});
      try { await db.backup(snapshot); } finally { db.close(); }
      const backup=new Database(snapshot,{readonly:true,fileMustExist:true});
      try {
        if(backup.pragma("integrity_check",{simple:true})!=="ok") throw Error("Backup failed");
      } finally { backup.close(); }
      console.log("Verified local SQLite backup",snapshot);
    }
    console.log("Verified local PostgreSQL import",await copy(snapshot,pg));
  } finally { await pg.end(); }
}

// Driver errors can contain document excerpts or connection strings.
main().catch(error=>{
  console.error("PostgreSQL import failed. Check source schema, project links, local connection and target namespace.",
    "Code:",error?.code ?? "validation");
  process.exitCode=1;
});
