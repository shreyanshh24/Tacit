# Phase 3.4 — PostgreSQL agent queue

Manual runs, cron, the PR watcher and Daily Scrum scans now save work before acknowledging it on PostgreSQL. SQLite retains the original direct execution path. PostgreSQL already stores run history, so a single transaction can create both the visible run and a pending job. This keeps the first version free of a second service or a cross-system write.

## Operating the queue

On the promoted local pgvector installation run `npm run pg:queue` once before starting the updated server. This installer takes a private logical dump, checks the archive catalog, creates the table and index, grants application DML privileges and compares existing rows and sequence states before commit. The manifest is designed for a small local database. It does not restore the backup. Existing runs are never put back into the queue. For other PostgreSQL installations apply scripts/postgres-queue.sql inside a migration transaction after the agents and agent_runs tables, then grant the application SELECT, INSERT, UPDATE and DELETE on tacit_full.agent_jobs.

## Phase 3.4B — run the worker separately

1. Start the website with `npm run dev` or `npm run start` after a production build.
2. In a second terminal at the same checkout, run `npm run worker`. Wait for the independent worker ready message. Both commands start the local database if needed. The worker loads the Next environment files, using development defaults unless NODE_ENV is production. Keep the project files, CLI tools and credentials available to the worker account.
3. Leave the worker terminal open during web restarts. Stop it gracefully with Ctrl+C or SIGTERM and wait for the current job to drain before stopping PostgreSQL. Forced process termination can interrupt work. Restart the worker separately after updating agent code or credentials.

Each worker executes one job at a time. Without a worker, submitted jobs remain queued until one starts. The web process still produces cron and PR events. Cron ticks missed during downtime are not backfilled. For unattended operation, supervise the worker separately and allow a shutdown grace period long enough for running agents. This local launcher does not install an OS service.

Use `npm run test:queue` for isolated Docker tests and `npm run test:postgres` for the production browser suite. The restart probe submits a job without a worker, starts one, pauses its repository lookup, shuts down Next.js, releases the lookup, and verifies the same run after restarting Next.js. The synthetic project has no repository, so the expected terminal result is a recorded configuration failure. Neither test requires real agent credentials.

## Execution guarantees

- Submission locks the scoped agent row and persists a queued run, input snapshot, project and repository in one transaction. Identical overlapping scheduled inputs reuse the outstanding run ID. Each manual submission is intentional and receives a new ID.
- The worker polls once per second when idle and waits five seconds after database errors. FOR UPDATE SKIP LOCKED lets other workers acquire different jobs without waiting. A pending predecessor blocks later runs for the same agent.
- A claim has a random token and a 90-second lease. A worker must still own the claim to transition from queued to running. An expired claim can be reclaimed up to three total claims. The worker rechecks the project and repository before executing.
- During execution the worker renews the lease every 20 seconds. Recovery marks an expired running job failed because a Jira update or PR comment may already exist. Inspect external systems before manually resubmitting. A normal provider error also ends the run. Completed jobs are cleaned up on a subsequent poll while history, logs and approval evidence remain in agent_runs and related tables.
- The queue does not guarantee exactly-once external writes. A stalled process may resume after lease expiry. Marking a run failed cannot stop a CLI or reverse remote actions. A single busy worker also defers recovery until it can poll again. Cancellation, isolated execution and idempotent external actions are future work. Do not scale cron or PR polling across servers on the assumption that completed triggers are globally deduplicated.

## Phase 3.4C — controls and health

Run `npm run pg:queue` again when upgrading the local installation from 3.4B, then restart both processes. For other deployments install scripts/postgres-queue-controls.sql after the original queue schema and grant the app SELECT, INSERT, UPDATE and DELETE on agent_workers and agent_retries. Existing runs stay intact.

Open Agents → Job queue. Every four seconds the panel reads the active project's counts and up to 50 runs, prioritizing unfinished work. Follow a run link to open its saved log. Health counts are shared across the worker pool. The API omits worker IDs, lease tokens, inputs and other projects' jobs. A worker reports every 10 seconds and becomes stale after 35 seconds without a report. A draining worker finishes its job and stops claiming. Heartbeats show process connectivity, not proof of a working AI provider or of progress inside a long tool call.

Cancel immediately prevents a queued run from starting, including one already claimed. Running jobs enter cancelling and remain in the agent's FIFO until the worker acknowledges the request. Cancellation is cooperative. A running CLI, model call, test or request may finish before the next checkpoint. Checks before posting reduce the risk of new external actions but cannot undo or atomically block an in-flight action. If the worker is lost, expired execution is marked failed for inspection.

Retry requires explicit confirmation of a failed run, no other active job for that agent, and an unchanged repository binding. A retry preserves the failed record, uses its saved input, and creates a new manual run linked to its parent. Each parent has at most one child. A chain permits two retries in addition to the original run. This limit is separate from the three automatic pre-execution claims. Review remote changes first. If the repository changed, configure and submit a new run instead.

## Reading the Agents dashboard

Execution service availability is shared across projects. A project can have zero configured agents while the service is available. Expand Service health for the worker counts and last report. Agent cards follow the queue refresh. A failed run shows a short reason when Tacit recognizes the failure. Open the run for its full log.

Manual means a direct submission, Scheduled means cron, Manual · Folder scan means a user requested a transcript scan, and Automatic · PR watcher means a matching PR triggered the run. Retry identifies a new attempt linked to a failed parent. Older scheduled PR Security runs with a PR number are inferred to be watcher submissions because the original format did not record the distinction.

PostgreSQL workers check CLI account status before repository validation and checkout. Antigravity uses its usage command and Claude uses its authentication status command. A successful check does not guarantee quota or model access. Gemini PR Quality checks for a configured API key. Restart the worker after changing provider configuration. PR Security uses the configured AGENT_PROVIDER and its account is checked the same way.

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
