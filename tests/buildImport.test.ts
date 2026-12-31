import assert from "node:assert/strict";
import test from "node:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("build workers can import the database module without opening or migrating a database", async () => {
  const previous = process.cwd();
  const dir = mkdtempSync(join(tmpdir(), "tacit-import-"));
  try {
    process.chdir(dir);
    const database = await import("../lib/db");
    const created = existsSync("data/tacit.db");
    if (created) database.getDb().close();
    assert.equal(created, false);
  } finally {
    process.chdir(previous);
    rmSync(dir,{recursive:true,force:true,maxRetries:5});
  }
});
