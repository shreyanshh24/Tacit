# Phase 3.4 — PostgreSQL agent queue

Manual runs, cron, the PR watcher and Daily Scrum scans now save work before acknowledging it on PostgreSQL. SQLite retains the original direct execution path. PostgreSQL already stores run history, so a single transaction can create both the visible run and a pending job. This keeps the first version free of a second service or a cross-system write.

## Operating the queue

On the promoted local pgvector installation run `npm run pg:queue` once before starting the updated server. This installer takes a private logical dump, checks the archive catalog, creates the table and index, grants application DML privileges and compares existing rows and sequence states before commit. The manifest is designed for a small local database. It does not restore the backup. Existing runs are never put back into the queue. For other PostgreSQL installations apply scripts/postgres-queue.sql inside a migration transaction after the agents and agent_runs tables, then grant the application SELECT, INSERT, UPDATE and DELETE on tacit_full.agent_jobs.

Start Tacit normally. Each long-running Node server starts one worker through instrumentation. No new worker command is required. With all servers offline, submitted work waits in PostgreSQL. Cron ticks missed during downtime are not backfilled. Use `npm run test:queue` for isolated Docker tests and `npm run test:postgres` for the production browser suite. Neither requires real agent credentials.

## Execution guarantees

- Submission locks the scoped agent row and persists a queued run, input snapshot, project and repository in one transaction. Identical overlapping scheduled inputs reuse the outstanding run ID. Each manual submission is intentional and receives a new ID.
- The worker polls once per second when idle and waits five seconds after database errors. FOR UPDATE SKIP LOCKED lets other workers acquire different jobs without waiting. A pending predecessor blocks later runs for the same agent.
- A claim has a random token and a 90-second lease. A worker must still own the claim to transition from queued to running. An expired claim can be reclaimed up to three total claims. The worker rechecks the project and repository before executing.
- During execution the worker renews the lease every 20 seconds. Recovery marks an expired running job failed because a Jira update or PR comment may already exist. Inspect external systems before manually resubmitting. A normal provider error also ends the run. Completed jobs are cleaned up on a subsequent poll while history, logs and approval evidence remain in agent_runs and related tables.
- The queue does not guarantee exactly-once external writes. A stalled process may resume after lease expiry. Marking a run failed cannot stop a CLI or reverse remote actions. A single busy server also defers recovery until it can poll again. Dedicated worker processes, cancellation, isolated execution and idempotent external actions are future work. Do not scale cron or PR polling across servers on the assumption that completed triggers are globally deduplicated.

## Inspection

Read this query in DBeaver using an authorized local admin connection. It avoids exposing run payloads or lease tokens.

~~~sql
SELECT j.run_id, j.project_id, j.agent_id, r.status, j.attempts,
       j.enqueued_at, j.lease_until
FROM tacit_full.agent_jobs j
JOIN tacit_full.agent_runs r ON r.id = j.run_id
ORDER BY j.run_id;
~~~

An empty result is normal after the worker drains the queue. For rollback stop submissions and let outstanding work finish before switching application versions. Keep the table in place. Older builds do not process queued work.
