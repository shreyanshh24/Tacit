import test from "node:test";
import assert from "node:assert/strict";
import {dependencies, inventory, classified} from "../scripts/databaseDependencies";

test("classify every runtime SQLite dependency before allowing new ones",()=>{
  assert.ok(dependencies('import {getDb as open} from "@/lib/db"'));
  assert.ok(dependencies('import Sql from "better-sqlite3"'));
  assert.ok(dependencies('store.prepare("SELECT 1")'));
  assert.equal(dependencies('import type {MemberRow} from "@/lib/db"'),false);
  assert.deepEqual(inventory(),Object.values(classified).flat().sort());
});
