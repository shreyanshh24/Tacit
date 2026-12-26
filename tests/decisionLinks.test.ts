import assert from "node:assert/strict";
import { after, test } from "node:test";
import Database from "better-sqlite3";
import { openSqliteFixture } from "./sqliteFixture";
import { findScrumDecisionMemory } from "../lib/agents/scrumDecisionMemory";

const { db, close } = openSqliteFixture();
after(close);

test("the migration indexes legacy ticket references exactly once without changing history", async () => {
  const legacy = new Database(":memory:");
  try {
    legacy.exec(`CREATE TABLE decisions(id INTEGER PRIMARY KEY, project_id INTEGER, source_ids TEXT);
      INSERT INTO decisions VALUES
      (1,10,'["pay-4","PAY-4","OPS_2-12","docs/a.md",23,"BAD-0","A-1x"]'),
      (2,11,'["PAY-4"]'), (3,NULL,'["PAY-4"]'), (4,10,'invalid'), (5,10,NULL)`);
    const before = legacy.prepare("SELECT * FROM decisions").all();
    const { ensureDecisionLinks } = await import("../lib/decisionLinks");
    ensureDecisionLinks(legacy);
    ensureDecisionLinks(legacy);
    assert.deepEqual(legacy.prepare("SELECT * FROM decisions").all(), before);
    assert.deepEqual(legacy.prepare("SELECT project_id,ticket,decision_id FROM decision_ticket_links ORDER BY 1,2").raw().all(),
      [[10,"OPS_2-12",1],[10,"PAY-4",1],[11,"PAY-4",2]]);
  } finally { legacy.close(); }
});

test("links follow insert, project moves, invalid JSON, rollback and delete", () => {
  db.exec(`INSERT INTO decisions(id,project_id,decision,source_ids) VALUES (30,1,'keep','["PAY-4","PAY-4"]')`);
  const links = () => db.prepare("SELECT project_id,ticket FROM decision_ticket_links WHERE decision_id=30").raw().all();
  assert.deepEqual(links(),[[1,"PAY-4"]]);
  db.exec(`UPDATE decisions SET project_id=2,source_ids='["pay-40"]' WHERE id=30`);
  assert.deepEqual(links(),[[2,"PAY-40"]]);
  db.exec("BEGIN; UPDATE decisions SET source_ids='broken' WHERE id=30");
  assert.deepEqual(links(),[]);
  db.exec("ROLLBACK");
  assert.deepEqual(links(),[[2,"PAY-40"]]);
  db.exec("DELETE FROM decisions WHERE id=30");
  assert.deepEqual(links(),[]);
});

test("indexed results preserve ordering, scope, multiple keys, quarantine and the eight eligible decision cap", () => {
  db.exec(`INSERT INTO documents(id,project_id,source,source_id,content,quarantined_at)
    VALUES(91,1,'jira','PAY-4','hidden','2026-01-01')`);
  const insert = db.prepare("INSERT INTO decisions(id,project_id,decision,source_ids,source_document_id) VALUES(?,?,'value',?,?)");
  for (let id=100;id<=111;id++)
    insert.run(id,id===111?2:1,id===109?'["PAY-4","OPS-7","pay-4"]':'["PAY-4"]',id===110?91:null);
  const keys = ["OPS-7","PAY-4","PAY-4"];
  const indexed = findScrumDecisionMemory(db,1,keys,"indexed");
  assert.deepEqual(indexed,findScrumDecisionMemory(db,1,keys,"json"));
  assert.deepEqual(indexed.map(m=>m.entry.id),[109,108,107,106,105,104,103,102]);
  assert.deepEqual(indexed[0].ticketKeys,["PAY-4","OPS-7"]);
  assert.deepEqual(findScrumDecisionMemory(db,1,["PAY-40"]),[]);
  assert.deepEqual(findScrumDecisionMemory(db,1,[]),[]);
  // Prove that the default path actually uses the derived index.
  db.exec("DELETE FROM decision_ticket_links WHERE decision_id=109");
  assert.equal(findScrumDecisionMemory(db,1,keys)[0].entry.id,108);
  assert.equal(findScrumDecisionMemory(db,1,keys,"json")[0].entry.id,109);
});
