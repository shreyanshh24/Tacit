import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Database } from "better-sqlite3";

// Use in a dedicated Node test process. Tacit resolves its DB path on import.
export function openSqliteFixture() {
  if (require.cache[require.resolve("../lib/db")]) {
    throw new Error("Open the SQLite fixture before importing application modules");
  }
  const originalDirectory = process.cwd();
  const directory = mkdtempSync(path.join(tmpdir(), "tacit-test-"));
  let db: Database | undefined;
  function close() {
    db?.close();
    process.chdir(originalDirectory);
    // Windows may briefly hold a directory handle after SQLite closes.
    rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }

  try {
    process.chdir(directory);
    // Load synchronously after changing directories.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const databaseModule = require("../lib/db") as typeof import("../lib/db");
    db = databaseModule.getDb();
    if (realpathSync(db.name) !== path.join(realpathSync(directory), "data", "tacit.db")) {
      db = undefined;
      throw new Error("Expected the database to be opened inside the test fixture");
    }
    return { db, close };
  } catch (error) {
    close();
    throw error;
  }
}
