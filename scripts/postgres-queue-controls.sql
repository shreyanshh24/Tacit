CREATE TABLE tacit_full.agent_retries (
  run_id bigint PRIMARY KEY REFERENCES tacit_full.agent_runs(id) ON DELETE CASCADE,
  parent_id bigint NOT NULL UNIQUE REFERENCES tacit_full.agent_runs(id) ON DELETE CASCADE,
  depth smallint NOT NULL CHECK (depth BETWEEN 1 AND 2),
  CHECK (parent_id < run_id)
);
CREATE TABLE tacit_full.agent_workers (
  worker_id uuid PRIMARY KEY,
  seen_at timestamptz NOT NULL DEFAULT now(),
  draining boolean NOT NULL DEFAULT false
);
