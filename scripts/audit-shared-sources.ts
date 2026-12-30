import {usingPostgres} from "../lib/databaseMode";
import Database from "better-sqlite3";
import { existsSync } from "node:fs";
import path from "node:path";
import { auditSharedSourceHistory, auditSharedSources, setSharedSourceQuarantine } from "../lib/sourceAudit";

function parseId(value: string | undefined): number | undefined {
  if (!value || !/^[1-9]\d*$/.test(value)) return;
  const id = Number(value);
  return Number.isSafeInteger(id) ? id : undefined;
}

async function main() {
  if(usingPostgres()) throw Error("This offline audit is SQLite-only. PostgreSQL is active.");
  const [command = "audit", projectArg, documentArg, ...extra] = process.argv.slice(2);
  const filename = path.join(process.cwd(), "data", "tacit.db");
  if (!existsSync(filename)) throw new Error("No Tacit database found at data/tacit.db.");

  if ((command === "audit" || command === "history") && projectArg === undefined) {
    const db = new Database(filename, { readonly: true, fileMustExist: true });
    try {
      const report = db.transaction(() =>
        command === "history" ? auditSharedSourceHistory(db) : auditSharedSources(db)
      )();
      console.log(JSON.stringify(report, null, 2));
    } finally {
      db.close();
    }
    return;
  }

  const projectId = projectArg === "unscoped" ? null : parseId(projectArg);
  const documentId = parseId(documentArg);
  if ((command !== "quarantine" && command !== "restore") ||
      projectId === undefined || documentId === undefined || extra.length) {
    throw new Error("Usage: npm run source-audit -- [audit | history | quarantine <project-id|unscoped> <document-id> | restore <project-id|unscoped> <document-id>]");
  }

  const { getDb } = await import("../lib/db");
  const db = getDb();
  try {
    if (!setSharedSourceQuarantine(db, projectId, documentId, command === "quarantine")) {
      throw new Error("No matching legacy source candidate in the specified project.");
    }
    console.log(command === "quarantine" ? "Document quarantined." : "Document restored.");
  } finally {
    db.close();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
