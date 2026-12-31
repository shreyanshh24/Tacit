-- Team access. Adds tables only. Existing tables are not changed.
-- account_id is always the member created at a person's first sign-in.
CREATE TABLE tacit_full.profiles (
  member_id bigint PRIMARY KEY REFERENCES tacit_full.members(id) ON DELETE CASCADE,
  job text NOT NULL
);
CREATE TABLE tacit_full.guest_members (
  member_id bigint PRIMARY KEY REFERENCES tacit_full.members(id) ON DELETE CASCADE,
  account_id bigint NOT NULL REFERENCES tacit_full.google_accounts(member_id) ON DELETE CASCADE,
  team_id bigint NOT NULL REFERENCES tacit_full.teams(id) ON DELETE CASCADE,
  UNIQUE(team_id, account_id)
);
CREATE TABLE tacit_full.project_access (
  project_id bigint NOT NULL REFERENCES tacit_full.projects(id) ON DELETE CASCADE,
  member_id bigint NOT NULL REFERENCES tacit_full.guest_members(member_id) ON DELETE CASCADE,
  joined_at text NOT NULL,
  PRIMARY KEY(project_id, member_id)
);
CREATE TABLE tacit_full.project_codes (
  project_id bigint PRIMARY KEY REFERENCES tacit_full.projects(id) ON DELETE CASCADE,
  code text NOT NULL UNIQUE
);
CREATE TABLE tacit_full.project_requests (
  project_id bigint NOT NULL REFERENCES tacit_full.projects(id) ON DELETE CASCADE,
  account_id bigint NOT NULL REFERENCES tacit_full.google_accounts(member_id) ON DELETE CASCADE,
  status text NOT NULL CHECK (status IN ('pending', 'declined')),
  created_at text NOT NULL,
  PRIMARY KEY(project_id, account_id)
);
CREATE TABLE tacit_full.project_invites (
  project_id bigint NOT NULL REFERENCES tacit_full.projects(id) ON DELETE CASCADE,
  email text NOT NULL,
  created_at text NOT NULL,
  PRIMARY KEY(project_id, email)
)
