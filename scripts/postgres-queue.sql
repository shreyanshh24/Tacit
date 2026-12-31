-- Pending work only. Run history and inputs remain in agent_runs.
CREATE TABLE tacit_full.agent_jobs (
  run_id bigint PRIMARY KEY REFERENCES tacit_full.agent_runs(id) ON DELETE CASCADE,
  project_id bigint NOT NULL REFERENCES tacit_full.projects(id),
  agent_id bigint NOT NULL REFERENCES tacit_full.agents(id),
  repo text,
  enqueued_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 3),
  token uuid,
  lease_until timestamptz,
  CHECK ((token IS NULL) = (lease_until IS NULL))
);
CREATE INDEX agent_jobs_fifo ON tacit_full.agent_jobs(agent_id,run_id);
