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

## Phase 3.5A/B — isolated PR Quality tests

Docker is the default for PR Quality test execution as of Phase 3.5E. Pull the pinned image below and restart the worker. The existing trusted revision check still applies. Run `npm run test:sandbox` with Docker running to verify isolation using synthetic fixtures.

~~~sh
docker pull node:22-alpine@sha256:83d923b3c7447fd998cbada9d918d67f64efc7375a104f4ce681f0e8cd496400
~~~

Docker mode copies regular JS and TS source files and the root package manifest into disposable memory. It skips hidden paths, node_modules and symlinks. Only files in that snapshot are available. It allows up to five tests, 3,000 files and 16 MiB of input. Dependency-free Node tests skip installation. Missing Docker, a missing image or unsupported dependencies stop the operation without local fallback. Use `TACIT_QUALITY_RUNTIME=local` to explicitly restore the original execution mode.

The test container has no external network or host mounts. It runs as UID 1000 with a read-only root filesystem, limited temporary storage, 512 MiB of memory, one CPU, a 64-process limit and a 90-second client timeout. Windows uses Docker through Ubuntu WSL. Output remains untrusted. Source files can contain embedded secrets. Checkout, model calls and the other agents remain outside this boundary. Keep the trusted-commit restriction in place.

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

For dependencies, provide a single npm project with a matching v2/v3 package-lock.json (8 MiB maximum), standard dependency ranges and public registry.npmjs.org tarballs with SHA-512 integrity. Private registries, Git/file dependencies, aliases and workspaces are unsupported. No project .npmrc or host credentials are copied. Package names and versions are visible to the registry.

A separate offline Docker container gets dependency metadata and verified tarballs and runs npm ci with lifecycle scripts disabled. Only a compressed node_modules archive (32 MiB maximum) passes through worker memory into the offline test container. Both stages use disposable storage (256 MiB work, 96 MiB temp) and each has a 90-second timeout. Packages needing install scripts or native executables on the noexec filesystem may fail.

Declaring Jest in dependencies or devDependencies selects the installed Jest CLI with JSON reporting, in-band execution and exact test paths. Otherwise Tacit uses Node TAP. Missing or incomplete reports are errors. The sandbox check generates a temporary npm lock for Jest 29.7.0 and requires public npm access. It checks mixed and passing results and verifies no host node_modules was created.

## Phase 3.5D — Docker failure recovery

Run `npm run test:sandbox` on a Docker host using cgroup v2 with no other Tacit sandbox jobs starting during the check. The check compares container names before and after failures. It uses disposable files and needs no database, worker or GitHub access.

- A broken shipping threshold should return a named failed assertion and preserve the checkout.
- A corrupted Jest checksum should stop installation. Restoring the original lock should allow Jest to run.
- Excess output (4,000,000 bytes per test stream) or a timeout should stop the job and trigger removal of its named container. The worker reports a warning if Docker cannot confirm cleanup.
- The test reads CPU, process, memory and swap controls, checks no-new-privileges and deliberately fills only the container's 96 MiB temporary filesystem. It does not stress the host with process or memory exhaustion.

The optional worker setting `TACIT_SANDBOX_TIMEOUT_MS` accepts whole milliseconds from 1 through 90000, defaulting to 90000. Each install and test stage gets its own deadline. Cleanup can take up to ten additional seconds. The 512 MiB memory limit includes no extra swap allowance. Retain the trusted commit check.

## Phase 3.5E — Offline installation and worker recovery

The worker validates all lock entries before fetching public HTTPS tarballs from registry.npmjs.org. It omits credentials, rejects redirects and verifies SHA-512 before sending bytes to Docker. Downloads share the install deadline and are limited to six concurrent requests, 1,000 unique URL/checksum pairs and 24 MiB total compressed packages per run. This includes optional and platform-specific packages. There is no persistent cache. Both containers use `--network=none`. Explicit local mode bypasses these protections.

Each container runs an independent deadline timer as PID 1. If the worker disappears, expiry stops the container and Docker removes it. A running job whose lease expires is marked failed. Inspect external actions before retrying to avoid duplicate comments.

Run `npm run test:queue -- --sandbox-crash` separately from the sandbox suite. It kills a disposable worker during a slow test, advances lease expiry in a temporary PostgreSQL database and checks recovery with a replacement worker. It assumes a healthy Docker daemon. It does not simulate machine loss or clean host checkout directories left by a sudden process exit.
