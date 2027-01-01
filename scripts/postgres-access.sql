-- Who may use the public site. Adds tables only, and is safe to run again.
CREATE TABLE IF NOT EXISTS tacit_full.access_people (
  email text PRIMARY KEY,
  name text NOT NULL,
  reason text NOT NULL,
  status text NOT NULL CHECK (status IN ('pending', 'accepted', 'declined', 'removed')),
  project_limit integer NOT NULL DEFAULT 3,
  created_at text NOT NULL,
  decided_at text
);
CREATE TABLE IF NOT EXISTS tacit_full.ai_daily (
  account_id bigint NOT NULL REFERENCES tacit_full.members(id) ON DELETE CASCADE,
  day text NOT NULL,
  used integer NOT NULL,
  PRIMARY KEY(account_id, day)
);
CREATE TABLE IF NOT EXISTS tacit_full.shared_sample (
  only_one integer PRIMARY KEY CHECK (only_one = 1),
  project_id bigint NOT NULL REFERENCES tacit_full.projects(id) ON DELETE CASCADE,
  ready integer NOT NULL
);
CREATE TABLE IF NOT EXISTS tacit_full.site_questions (
  ref text PRIMARY KEY,
  name text NOT NULL,
  email text NOT NULL,
  message text NOT NULL,
  created_at text NOT NULL,
  answered_at text
);
