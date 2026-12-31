import {databaseMode} from "./databaseMode";
import Database from "better-sqlite3";
import { ensureDecisionLinks } from "./decisionLinks";
import { encodeEmbedding, decodeEmbedding } from "./embeddings";
import path from "path";
import fs from "fs";

const DATA_DIR = path.join(process.cwd(), "data");
const DB_PATH = path.join(DATA_DIR, "tacit.db");

// Reuse a single connection across Next.js hot reloads in dev.
const globalForDb = globalThis as unknown as { __tacitDb?: Database.Database };

export function getDb(): Database.Database {
  const mode=databaseMode();
  if(mode!=="sqlite" && mode!=="verify-postgres") throw Error("Invalid TACIT_DB_MODE");
  if (globalForDb.__tacitDb) {
    // Connection may be cached across hot-reloads from before newer
    // migrations existed — apply them once per module evaluation.
    const db = globalForDb.__tacitDb;
    if (!migrationsApplied) db.transaction(() => applyMigrations(db)).immediate();
    return globalForDb.__tacitDb;
  }

  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

  const db = new Database(DB_PATH);
  try {
    db.pragma("journal_mode = WAL");
    // Serialize schema checks and writes across server workers.
    db.transaction(() => {
      initSchema(db);
      applyMigrations(db);
    }).immediate();
  } catch (error) {
    migrationsApplied = false;
    db.close();
    throw error;
  }
  globalForDb.__tacitDb = db;
  return db;
}

// Runs at most once per module evaluation (resets on hot reload, so a cached
// connection still picks up newly-added columns without a full restart).
let migrationsApplied = false;
function applyMigrations(db: Database.Database) {
  if (migrationsApplied) return;
  ensureColumn(db, "plans", "project_id", "INTEGER");
  db.exec(`
    CREATE TABLE IF NOT EXISTS ai_usage (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      team_id INTEGER NOT NULL,
      project_id INTEGER NOT NULL,
      provider TEXT NOT NULL,
      model TEXT,
      operation TEXT NOT NULL,
      status TEXT NOT NULL,
      attempts INTEGER NOT NULL,
      input_tokens INTEGER,
      output_tokens INTEGER,
      total_tokens INTEGER,
      first_text_ms REAL,
      duration_ms REAL NOT NULL,
      cost_usd REAL,
      cost_source TEXT
    );
    CREATE INDEX IF NOT EXISTS ai_usage_project ON ai_usage(team_id,project_id,created_at);
    CREATE TABLE IF NOT EXISTS assumption_dependencies (
      project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      assumption_id INTEGER NOT NULL REFERENCES assumptions(id) ON DELETE CASCADE,
      decision_id INTEGER NOT NULL REFERENCES decisions(id) ON DELETE CASCADE,
      ticket TEXT NOT NULL,
      via TEXT,
      PRIMARY KEY(project_id, assumption_id, decision_id, ticket)
    ) WITHOUT ROWID;
    -- A human's resolution of an assumption warning, recorded against the exact
    -- decision version the warning was shown on. When the decision changes
    -- again the current successor differs, no row matches, and the warning
    -- reopens -- so a cosmetic edit of an UNRELATED decision never re-warns.
    CREATE TABLE IF NOT EXISTS assumption_resolutions (
      project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      assumption_id INTEGER NOT NULL REFERENCES assumptions(id) ON DELETE CASCADE,
      decision_id INTEGER NOT NULL REFERENCES decisions(id) ON DELETE CASCADE,
      status TEXT NOT NULL CHECK(status IN ('valid','needs-revision','invalid')),
      reviewed_by INTEGER,
      reviewed_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      explanation TEXT,
      PRIMARY KEY(project_id, assumption_id, decision_id)
    ) WITHOUT ROWID;
  `);
  ensureColumn(db, "interviews", "answered_by", "INTEGER");
  ensureColumn(db, "interviews", "project_id", "INTEGER");
  ensureColumn(db, "documents", "project_id", "INTEGER");
  ensureColumn(db, "documents", "member_id", "INTEGER");
  ensureColumn(db, "documents", "linked_jira_key", "TEXT");
  ensureColumn(db, "documents", "linked_jira_url", "TEXT");
  ensureColumn(db, "documents", "sync_origin", "TEXT");
  ensureColumn(db, "documents", "quarantined_at", "TEXT");
  ensureColumn(db, "documents", "superseded_at", "TEXT");
  ensureColumn(db, "documents", "source_deleted_at", "TEXT");
  ensureColumn(db, "decisions", "project_id", "INTEGER");
  ensureColumn(db, "decisions", "source_document_id", "INTEGER");
  ensureColumn(db, "projects", "jira_base_url", "TEXT");
  ensureColumn(db, "projects", "jira_email", "TEXT");
  ensureColumn(db, "projects", "jira_token", "TEXT");
  ensureColumn(db, "members", "role", "TEXT");
  db.exec(`
    CREATE TABLE IF NOT EXISTS google_accounts (
      subject TEXT PRIMARY KEY NOT NULL,
      member_id INTEGER UNIQUE NOT NULL REFERENCES members(id) ON DELETE CASCADE,
      verified_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS github_accounts (
      member_id INTEGER PRIMARY KEY REFERENCES google_accounts(member_id) ON DELETE CASCADE,
      github_id INTEGER NOT NULL UNIQUE, login TEXT NOT NULL, encrypted TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS github_projects (
      project_id INTEGER PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
      member_id INTEGER NOT NULL REFERENCES github_accounts(member_id) ON DELETE CASCADE,
      repository_id INTEGER NOT NULL, repo TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS github_attempts (
      state_hash TEXT PRIMARY KEY, session_hash TEXT NOT NULL, member_id INTEGER NOT NULL,
      project_id INTEGER NOT NULL, expires_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS auth_sessions (
      token_hash TEXT PRIMARY KEY NOT NULL,
      member_id INTEGER NOT NULL REFERENCES google_accounts(member_id) ON DELETE CASCADE,
      project_id INTEGER REFERENCES projects(id) ON DELETE SET NULL,
      expires_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS session_expiry ON auth_sessions(expires_at);
    CREATE TABLE IF NOT EXISTS profiles (
      member_id INTEGER PRIMARY KEY REFERENCES members(id) ON DELETE CASCADE, job TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS guest_members (
      member_id INTEGER PRIMARY KEY REFERENCES members(id) ON DELETE CASCADE,
      account_id INTEGER NOT NULL REFERENCES google_accounts(member_id) ON DELETE CASCADE,
      team_id INTEGER NOT NULL REFERENCES teams(id) ON DELETE CASCADE, UNIQUE(team_id, account_id)
    );
    CREATE TABLE IF NOT EXISTS project_access (
      project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      member_id INTEGER NOT NULL REFERENCES guest_members(member_id) ON DELETE CASCADE,
      joined_at TEXT NOT NULL, PRIMARY KEY(project_id, member_id)
    );
    CREATE TABLE IF NOT EXISTS project_codes (
      project_id INTEGER PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE, code TEXT NOT NULL UNIQUE
    );
    CREATE TABLE IF NOT EXISTS project_requests (
      project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      account_id INTEGER NOT NULL REFERENCES google_accounts(member_id) ON DELETE CASCADE,
      status TEXT NOT NULL CHECK (status IN ('pending', 'declined')),
      created_at TEXT NOT NULL, PRIMARY KEY(project_id, account_id)
    );
    CREATE TABLE IF NOT EXISTS project_invites (
      project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      email TEXT NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY(project_id, email)
    );
    CREATE TABLE IF NOT EXISTS login_challenges (
      browser_hash TEXT PRIMARY KEY NOT NULL, nonce TEXT NOT NULL, expires_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS activity_tags (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      activity_id INTEGER NOT NULL,
      member_id INTEGER NOT NULL,
      created_at TEXT DEFAULT (datetime('now')),
      UNIQUE(activity_id, member_id)
    );

    -- v2: unified Chat -------------------------------------------------------
    CREATE TABLE IF NOT EXISTS chat_conversations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id INTEGER,
      member_id INTEGER,
      title TEXT,
      created_at TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS chat_messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      conversation_id INTEGER NOT NULL,
      role TEXT NOT NULL,            -- 'user' | 'assistant'
      mode TEXT,                     -- classified/forced intent for this turn
      content TEXT,
      sources TEXT,                  -- JSON array of source metadata
      created_at TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS source_review_acknowledgments (
      project_id INTEGER NOT NULL,
      record_type TEXT NOT NULL CHECK (record_type IN ('decision', 'answer')),
      record_id INTEGER NOT NULL,
      version TEXT NOT NULL,
      reviewer_id INTEGER NOT NULL,
      reviewed_at TEXT NOT NULL,
      PRIMARY KEY (project_id, record_type, record_id)
    );

    CREATE TABLE IF NOT EXISTS decision_extraction_sources (
      project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      source_key TEXT NOT NULL,
      content_hash TEXT NOT NULL,
      PRIMARY KEY (project_id, source_key, content_hash)
    );

    CREATE TABLE IF NOT EXISTS jira_ticket_links (
      project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      ticket TEXT NOT NULL,
      related TEXT NOT NULL,
      CHECK(ticket < related),
      PRIMARY KEY(project_id,ticket,related)
    ) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS jira_links_reverse ON jira_ticket_links(project_id,related,ticket);
    CREATE INDEX IF NOT EXISTS jira_active_keys ON documents(project_id,source_id)
      WHERE source='jira' AND quarantined_at IS NULL AND superseded_at IS NULL AND source_deleted_at IS NULL;
    CREATE TRIGGER IF NOT EXISTS clear_jira_links AFTER UPDATE OF jira_base_url,jira_project_key ON projects
      WHEN OLD.jira_base_url IS NOT NEW.jira_base_url OR OLD.jira_project_key IS NOT NEW.jira_project_key
      BEGIN DELETE FROM jira_ticket_links WHERE project_id=OLD.id; END;

    CREATE TABLE IF NOT EXISTS jira_issue_deletions (
      project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      issue_key TEXT NOT NULL,
      confirmed_at TEXT NOT NULL,
      PRIMARY KEY (project_id, issue_key)
    );

    INSERT OR IGNORE INTO jira_issue_deletions (project_id, issue_key, confirmed_at)
    SELECT archived.project_id, archived.source_id, MIN(archived.source_deleted_at)
    FROM documents archived JOIN projects p ON p.id = archived.project_id
    WHERE archived.source = 'jira' AND archived.source_id IS NOT NULL AND archived.source_deleted_at IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM documents active WHERE active.project_id = archived.project_id
        AND active.source = 'jira' AND active.source_id = archived.source_id AND active.superseded_at IS NULL)
    GROUP BY archived.project_id, archived.source_id;

    -- v2: Agents -------------------------------------------------------------
    CREATE TABLE IF NOT EXISTS agents (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id INTEGER,
      type TEXT NOT NULL,            -- 'scrum' | 'tester' | 'pr_security'
      name TEXT,
      config TEXT,                   -- JSON config (branch, ticket, pr, transcripts…)
      enabled INTEGER DEFAULT 1,
      schedule_cron TEXT,            -- cron expression for scheduled agents
      created_at TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS test_outcomes (
      run_id INTEGER PRIMARY KEY,
      project_id INTEGER NOT NULL,
      ticket TEXT NOT NULL,
      branch TEXT NOT NULL,
      repo TEXT NOT NULL,
      command TEXT NOT NULL,
      verdict TEXT NOT NULL CHECK(verdict IN ('pass', 'fail')),
      assertions TEXT NOT NULL,
      recorded_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'approved', 'rejected')),
      reviewed_by INTEGER,
      reviewed_at TEXT
    );
    CREATE INDEX IF NOT EXISTS test_outcomes_by_ticket ON test_outcomes(project_id,status,ticket,run_id);
    CREATE TABLE IF NOT EXISTS scrum_evidence (
      run_id INTEGER PRIMARY KEY,
      filename TEXT NOT NULL,
      transcript TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS scrum_proposals (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id INTEGER NOT NULL,
      run_id INTEGER NOT NULL REFERENCES scrum_evidence(run_id),
      fingerprint TEXT NOT NULL,
      payload TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected')),
      reviewed_by INTEGER,
      reviewed_at TEXT,
      decision_id INTEGER,
      UNIQUE(project_id, fingerprint)
    );
    CREATE INDEX IF NOT EXISTS scrum_pending ON scrum_proposals(project_id,status,id);

    CREATE TABLE IF NOT EXISTS agent_runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      agent_id INTEGER NOT NULL,
      status TEXT DEFAULT 'queued',  -- 'queued' | 'running' | 'done' | 'failed'
      trigger TEXT,                  -- 'manual' | 'schedule'
      input TEXT,                    -- JSON snapshot of the config used
      started_at TEXT,
      finished_at TEXT,
      log TEXT,                      -- streamed agent transcript/log
      result TEXT,                   -- JSON structured result
      jira_ref TEXT,                 -- ticket key it posted to
      pr_ref TEXT                    -- PR number/url it posted to
    );
  `);
  // Live structured test results for the Tester agent (rendered as pass/fail cards).
  ensureColumn(db, "agent_runs", "github_repo", "TEXT");
  ensureColumn(db, "agent_runs", "tests_json", "TEXT");
  // Live structured progress cards for the Scrum + PR-Security agents.
  ensureColumn(db, "agent_runs", "steps_json", "TEXT");
  // Anchor approved test evidence to the immutable commit it ran against,
  // not just the moving branch, so "as of which code?" is always answerable.
  ensureColumn(db, "test_outcomes", "commit_sha", "TEXT");
  // Chat: incremental streaming + resume (content written as it generates).
  ensureColumn(db, "chat_messages", "status", "TEXT");
  ensureColumn(db, "chat_messages", "meta", "TEXT");
  ensureColumn(db, "source_review_acknowledgments", "review_token", "TEXT");
  ensureDecisionLinks(db);
  db.exec(`
    CREATE TABLE IF NOT EXISTS decision_versions (
      project_id INTEGER NOT NULL,
      previous_id INTEGER NOT NULL UNIQUE REFERENCES decisions(id) ON DELETE CASCADE,
      decision_id INTEGER PRIMARY KEY REFERENCES decisions(id) ON DELETE CASCADE,
      version INTEGER NOT NULL CHECK(version >= 2),
      changed_by INTEGER NOT NULL,
      changed_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      reason TEXT NOT NULL,
      CHECK(previous_id <> decision_id)
    );
  `);
  backfillEmbeddingBlobs(db);
  migrationsApplied = true;
}


/**
 * One-time: re-encode any JSON-text embeddings as Float32 BLOBs so the vector
 * scan skips JSON parsing. Safe to run repeatedly (only touches text rows) and
 * safe to skip (decodeEmbedding reads either form); it only speeds existing
 * data. New writes already store BLOBs.
 */
export function backfillEmbeddingBlobs(db: Database.Database) {
  const rows = db
    .prepare("SELECT id, embedding FROM documents WHERE typeof(embedding) = 'text'")
    .all() as { id: number; embedding: string }[];
  if (!rows.length) return;
  const update = db.prepare("UPDATE documents SET embedding = @blob WHERE id = @id");
  db.transaction(() => {
    for (const row of rows) {
      const vec = decodeEmbedding(row.embedding);
      if (vec) update.run({ id: row.id, blob: encodeEmbedding(vec) });
    }
  })();
}

export function initSchema(db: Database.Database) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS documents (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      source TEXT NOT NULL,
      source_id TEXT,
      author TEXT,
      ts TEXT,
      title TEXT,
      content TEXT NOT NULL,
      embedding TEXT
    );

    CREATE TABLE IF NOT EXISTS decisions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT,
      decision TEXT,
      reasoning TEXT,
      alternatives TEXT,
      people TEXT,
      outcome TEXT,
      ts TEXT,
      source_ids TEXT
    );

    CREATE TABLE IF NOT EXISTS plans (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT,
      content TEXT,
      created_at TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS assumptions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      plan_id INTEGER,
      text TEXT,
      why_load_bearing TEXT,
      risk TEXT,
      stated_or_implicit TEXT,
      validated INTEGER DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS interviews (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      trigger_type TEXT,
      trigger_ref TEXT,
      person TEXT,
      questions TEXT,
      answers TEXT,
      status TEXT DEFAULT 'pending',
      answered_by INTEGER,
      created_at TEXT DEFAULT (datetime('now'))
    );

    -- Multi-tenant / collaboration layer -------------------------------------

    CREATE TABLE IF NOT EXISTS teams (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      created_at TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS members (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      team_id INTEGER NOT NULL,
      name TEXT NOT NULL,
      email TEXT,
      created_at TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS projects (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      team_id INTEGER NOT NULL,
      name TEXT NOT NULL,
      owner_member_id INTEGER,
      jira_project_key TEXT,
      created_at TEXT DEFAULT (datetime('now'))
    );

    -- Attributed activity feed across all views.
    CREATE TABLE IF NOT EXISTS activities (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      team_id INTEGER,
      project_id INTEGER,
      member_id INTEGER,
      type TEXT NOT NULL,          -- 'memory' | 'assumptions' | 'foresight' | 'interview' | 'jira_import'
      title TEXT,
      detail TEXT,
      ref TEXT,
      created_at TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS comments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      activity_id INTEGER NOT NULL,
      member_id INTEGER,
      body TEXT NOT NULL,
      created_at TEXT DEFAULT (datetime('now'))
    );
  `);

  // Lightweight migrations for databases created before newer columns existed.
  ensureColumn(db, "interviews", "answered_by", "INTEGER");
  ensureColumn(db, "documents", "project_id", "INTEGER");
  ensureColumn(db, "documents", "member_id", "INTEGER");
  ensureColumn(db, "documents", "linked_jira_key", "TEXT");
  ensureColumn(db, "documents", "linked_jira_url", "TEXT");
}

/** Add a column to an existing table if it isn't already present. */
function ensureColumn(
  db: Database.Database,
  table: string,
  column: string,
  type: string
) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
  if (!cols.some((c) => c.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
  }
}

// --- Row types ---------------------------------------------------------------

export interface DocumentRow {
  id: number;
  source: string;
  source_id: string | null;
  author: string | null;
  ts: string | null;
  title: string | null;
  content: string;
  embedding: string | null;
  project_id: number | null;
  member_id: number | null;
  linked_jira_key: string | null;
  linked_jira_url: string | null;
}

export interface DecisionRow {
  id: number;
  title: string | null;
  decision: string | null;
  reasoning: string | null;
  alternatives: string | null;
  people: string | null;
  outcome: string | null;
  ts: string | null;
  source_ids: string | null;
  source_document_id: number | null;
  project_id: number | null;
}

export interface InterviewRow {
  id: number;
  trigger_type: string | null;
  trigger_ref: string | null;
  person: string | null;
  questions: string | null;
  answers: string | null;
  status: string;
  answered_by: number | null;
  project_id: number | null;
  created_at: string;
}

export interface TeamRow {
  id: number;
  name: string;
  created_at: string;
}

export interface MemberRow {
  id: number;
  team_id: number;
  name: string;
  email: string | null;
  role: string | null;
  job?: string | null;
  created_at: string;
}

export interface ProjectRow {
  id: number;
  team_id: number;
  name: string;
  owner_member_id: number | null;
  jira_project_key: string | null;
  jira_base_url: string | null;
  jira_email: string | null;
  jira_token: string | null;
  created_at: string;
}

export interface ActivityRow {
  id: number;
  team_id: number | null;
  project_id: number | null;
  member_id: number | null;
  type: string;
  title: string | null;
  detail: string | null;
  ref: string | null;
  created_at: string;
}

export interface CommentRow {
  id: number;
  activity_id: number;
  member_id: number | null;
  body: string;
  created_at: string;
}

export interface ChatConversationRow {
  id: number;
  project_id: number | null;
  member_id: number | null;
  title: string | null;
  created_at: string;
}

export interface ChatMessageRow {
  id: number;
  conversation_id: number;
  role: string;
  mode: string | null;
  content: string | null;
  sources: string | null;
  status: string | null; // 'streaming' | 'done' | 'error' (assistant messages)
  meta: string | null; // JSON { sources, cards }
  created_at: string;
}

export type AgentType = "scrum" | "tester" | "pr_security" | "pr_quality";

export interface AgentRow {
  id: number;
  project_id: number | null;
  type: string;
  name: string | null;
  config: string | null;
  enabled: number;
  schedule_cron: string | null;
  created_at: string;
}

export interface AgentRunRow {
  id: number;
  agent_id: number;
  status: string;
  trigger: string | null;
  input: string | null;
  started_at: string | null;
  finished_at: string | null;
  log: string | null;
  result: string | null;
  jira_ref: string | null;
  pr_ref: string | null;
  tests_json: string | null;
  steps_json: string | null;
}
