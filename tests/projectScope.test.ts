import assert from "node:assert/strict";
import { after, test } from "node:test";
import { openSqliteFixture } from "./sqliteFixture";
import {
  MissingProjectError,
  requireProjectId,
  activeDocuments,
} from "../lib/projectScope";

const { db, close } = openSqliteFixture();
after(close);

test("requireProjectId accepts a positive integer and rejects anything else", () => {
  assert.equal(requireProjectId(5), 5);
  for (const bad of [null, undefined, 0, -1, 1.5, Number.NaN, "7" as unknown as number]) {
    assert.throws(() => requireProjectId(bad as number | null), MissingProjectError);
  }
});

test("scoped reads bind the project and refuse an unscoped query", () => {
  db.exec(`
    DELETE FROM documents;
    INSERT INTO documents(id,source,source_id,content,embedding,project_id) VALUES
      (1,'jira','A-1','mine','[1,0]',100),
      (2,'jira','A-2','theirs','[1,0]',200);
  `);
  const pid = requireProjectId(100);

  assert.deepEqual(activeDocuments(db, pid, { exact: "A-1" }).map(r => r.content), ["mine"]);
  assert.deepEqual(activeDocuments(db, pid, { exact: "A-2" }), []);
});

test("raw SQL cannot replace a project-scoped document lookup", () => {
  for (const sql of ["SELECT @projectId, content FROM documents", "SELECT content FROM documents WHERE project_id = @projectId OR 1=1"]) {
    // @ts-expect-error The API accepts only typed lookups. Reject raw SQL at runtime too.
    assert.throws(() => activeDocuments(db, requireProjectId(100), sql));
  }
});

test("winner lookup rechecks project, quarantine and version eligibility", async () => {
  const { activeDocumentsById } = await import("../lib/projectScope");
  db.exec("DELETE FROM documents; INSERT INTO documents(id,source,content,project_id) VALUES(1,'upload','mine',100),(2,'upload','foreign',200),(3,'upload','old',100),(4,'upload','hidden',100); UPDATE documents SET superseded_at=CURRENT_TIMESTAMP WHERE id=3; UPDATE documents SET quarantined_at=CURRENT_TIMESTAMP WHERE id=4");
  assert.deepEqual(activeDocumentsById(db,requireProjectId(100),[1,2,3,4]).map(r=>r.id),[1]);
});
