import type { Database } from "better-sqlite3";

// Mirror normalizeScrumTicket for exact, ASCII Jira references. Use built-in
// SQLite functions so any writer can maintain the links without registering JS.
function ticketRows(source: "d" | "NEW") {
  const refs = `CASE WHEN json_valid(${source}.source_ids) THEN ${source}.source_ids ELSE '[]' END`;
  return `SELECT DISTINCT ${source}.project_id, upper(ref.value), ${source}.id
    FROM ${source === "d" ? "decisions d, " : ""}json_each(${refs}) ref
    WHERE ${source}.project_id IS NOT NULL AND ref.type='text'
      AND upper(ref.value) GLOB '[A-Z]*-[1-9]*'
      AND upper(substr(ref.value,1,instr(ref.value,'-')-1)) NOT GLOB '*[^A-Z0-9_]*'
      AND substr(ref.value,instr(ref.value,'-')+1) NOT GLOB '*[^0-9]*'`;
}

export function ensureDecisionLinks(db: Database) {
  // DDL and initial population commit together. Existing databases pay for
  // one scan on migration, never a rebuild on every application start.
  db.transaction(() => {
    if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='decision_ticket_links'").get()) return;
    db.exec(`
      CREATE TABLE decision_ticket_links (
        project_id INTEGER NOT NULL,
        ticket TEXT NOT NULL,
        decision_id INTEGER NOT NULL REFERENCES decisions(id) ON DELETE CASCADE,
        PRIMARY KEY(project_id,ticket,decision_id)
      ) WITHOUT ROWID;
      CREATE INDEX decision_links_by_decision ON decision_ticket_links(decision_id);

      INSERT INTO decision_ticket_links ${ticketRows("d")};

      CREATE TRIGGER decision_links_insert AFTER INSERT ON decisions BEGIN
        INSERT INTO decision_ticket_links ${ticketRows("NEW")};
      END;
      CREATE TRIGGER decision_links_update AFTER UPDATE OF id, project_id, source_ids ON decisions BEGIN
        DELETE FROM decision_ticket_links WHERE decision_id=OLD.id;
        INSERT INTO decision_ticket_links ${ticketRows("NEW")};
      END;
      CREATE TRIGGER decision_links_delete AFTER DELETE ON decisions BEGIN
        DELETE FROM decision_ticket_links WHERE decision_id=OLD.id;
      END;
    `);
  }).immediate();
}
