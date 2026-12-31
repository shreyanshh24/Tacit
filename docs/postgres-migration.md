# Phase 3.2D — switching workspace queries

See the [Phase 3.2D.6 dependency audit and cutover gates](database-cutover-audit.md) before changing database modes.

The first portable repository covers GET and POST on /api/projects and /api/conversations. It takes authenticated session IDs from the routes, binds query parameters and returns the same public fields on both databases. The PostgreSQL adapter targets tacit_full explicitly. Creation checks membership in the same SQL statement that inserts the row. Neither driver retries a failed write on another database.

## Phase 3.2D.2 — identity and Chat

Google challenges, account creation, session rotation, expiry, project selection, logout and Chat persistence use lib/authChatStore.ts. The running app always uses live SQLite for identity and writes. Never use a staging token to authenticate a request. Browser cookies and existing records need no conversion.

The two adapters execute the same parameterized steps. SQLite uses an immediate transaction for grouped writes. PostgreSQL requires a transaction callback bound to one connection for those operations. A question and its streaming answer are created together. Generation starts after commit. Updates only affect streaming assistant messages in that project. Document retrieval, citation enrichment, source reviews and AI usage tracking remain separate SQLite workflows.

Run the adapter checks with `node --import tsx --test tests/authChatStore.test.ts`. These use temporary SQLite and PGlite data, including test accounts. The live comparison never replays credentials.

## Phase 3.2D.3 — documents and memory retrieval

Capture and Chat use one save operation. The caller supplies the authenticated project and member. The store rechecks membership, allocates a project-local UPLOAD number above existing references and saves the note with its embedding in one transaction. SQLite uses an immediate transaction. PostgreSQL locks the project row in isolated write tests. Existing IDs, references and content stay unchanged. Demo seed imports now add missing references only within the selected project.

The memory store filters out quarantined, superseded and deleted rows before ranking and checks eligibility again when loading the winners. It accepts legacy JSON and Float32 vectors. SQLite workers and the main thread share ranking code. Ties use the lower document ID first. PostgreSQL currently sends vectors to the same JavaScript ranking function. This is still a full scan and has no pgvector dependency. Exact decision citations can open historical versions. Legacy path-only references retain ambiguity checks.

In verify-postgres mode, Capture lists, saved decision source queries, extraction candidates, ticket lookups and ranked search results are compared with the read-only snapshot. A difference stops that read. The synchronous SQLite benchmark entry point remains local. Use SQLite mode when adding data. The snapshot does not follow new writes.

File sync uses the SQLite document sync store. Jira publication moved to the portable Jira store in 3.2D.5. Each operation preserves cited versions inside its own transaction. PostgreSQL file publication, Chat snapshot enrichment and source audits still need migration before cutover. Test with `node --import tsx --test tests/memoryStore.test.ts tests/retrievalWorker.test.ts`.

## Phase 3.2D.4 — decisions, version history and assumption warnings

The Decisions API, Chat decision cards, citation successor lookup, agent decision context and plan analysis use the decision store. SQLite is the live writer in both modes. PostgreSQL writes run in disposable PGlite tests using a pinned transaction. Existing SQLite triggers index ticket references. PostgreSQL extraction explicitly inserts the link in the same transaction as the decision and extraction receipt.

A revision checks the member and both decisions in one project. SQLite uses an immediate transaction. PostgreSQL locks the project row before checking the current version. A human edit keeps the original document on the old version. Ticket lookup follows version links, caps results at eight, and permits at most two one-hop related matches within the existing byte budget.

Plan analysis saves the decision IDs seen before inference. A review applies only to its exact successor. A later revision reopens the warning. Removing a related Jira edge hides that path without deleting review history. Jira import still publishes documents and links together in SQLite. Agent approvals are covered in 3.2D.5. Source review acknowledgments remain separate.

### Existing PostgreSQL snapshots

Older snapshots use a three-column key on assumption_dependencies. Two tickets can connect one assumption to the same decision. Before enabling PostgreSQL writes, run `scripts/postgres-dependency-key.sql` on the backed-up staging database with the schema owner. It checks the existing constraint, adds ticket to the key and can be rerun. It takes a table lock during the change. New full imports include this fix. The verifier never changes the schema or data.

Run `node --import tsx --test tests/decisionStore.test.ts` for three-version history, stale or foreign writes, plan baselines, re-imported links, extraction deduplication, the schema upgrade and sample import preservation. The live verifier compares project histories, decision and Jira links, effective warnings, agent memory for each linked key and source successors. Zero warnings in a snapshot give no coverage of a populated warning, so keep these fixture tests.

## Phase 3.2D.5 — agent execution, approvals, integrations and usage

The operation store supplies project-scoped agents, run history, live progress, scheduled jobs, folder-watch inputs and PR deduplication. The live adapter completes every SQLite write synchronously before returning to the calling scheduler or log callback. The PostgreSQL adapter awaits the same operations on a transaction-bound client. Before a live PostgreSQL cutover, convert synchronous worker callers to await writes in order and coordinate cron ownership across instances. The current in-process cron scheduler does not guarantee exactly-once execution across servers.

The agent list reads the latest run summaries separately from full logs. Completion and test evidence commit together. A failed evidence insert rolls back completion. Reviews require team membership, the run's project and a pending state. Scrum approval adds its decision and ticket links atomically. Repeated submissions return a conflict. Deletion returns HTTP 409 for running jobs or retained evidence. The UI explains the refusal. No records are purged by this migration.

GitHub login attempts are bound to a member, project, browser session and expiry. Refresh uses the previous encrypted value as a condition. Binding a repository rechecks the owner and GitHub identity. Jira import verifies the connection again after remote calls, publishes documents and relationships together and retires only confirmed versions. Scrum and Tester read the project Jira settings. A partial project connection cannot use environment credentials. For agent runs, save Jira settings in the project. Direct connector calls omitting a connection entirely retain the development environment fallback.

Usage writes validate team and project together. The counters, duration, cost and cost source are recorded without prompts or responses. Unscoped calls still have no project attribution. Jira tokens retain their existing storage format and require protection before production.

Verification mode compares agent lists, latest summaries, recent run lists, individual run details and approval lists. The scheduler, watcher, authorization, secrets and all writes use the live database only. The CLI additionally compares job schedules, watcher definitions, project repository bindings, Jira settings, and usage rows without printing secrets. Run counts cover the latest 20 per agent. Proposal counts cover pending proposals, and outcomes include pending and approved reports. Empty collections require fixture tests. Use `node --import tsx --test tests/operationsStore.test.ts` to test both engines without external accounts.

## Check a snapshot without changing the app

1. Start the local server with `npm run pg:up` if needed.
2. Run `npm run pg:verify` in another terminal. It opens SQLite read-only without running startup migrations and uses a read-only PostgreSQL transaction. Both snapshots stay fixed during the check.
3. Compare the team and project totals and the conversation list counts. This tests the same queries as the two list endpoints, including their 50 most recent conversations per project limit. It also compares the public workspace details for one member per project and every message in those conversations, including content and metadata. Older conversations outside that limit are excluded. For each project the verifier compares capture lists, extraction inputs, saved source versions and raw embedding values. It uses one existing decodable vector per eligible project to compare the top eight results. These are parity checks. They do not measure answer quality. Unassigned legacy documents are outside the project checks.

## Server modes

- Leave TACIT_DB_MODE unset or set it to sqlite for ordinary development. No PostgreSQL connection is opened.
- To verify lists, conversation detail and memory reads in a quiet local environment, set TACIT_DB_MODE=verify-postgres in .env.local and restart. The gateway returns PostgreSQL results only after comparing them with authoritative SQLite results. Stale or unavailable PostgreSQL returns HTTP 503, without sending row contents or driver details to the browser. Unknown modes are rejected. Connections are pooled, limited to four and set to read-only by default.
- Both modes write only to SQLite. A write can therefore make the next verified read differ, including when polling a new answer. Set TACIT_DB_MODE=sqlite and restart to resume normal reads. Do not overwrite an earlier snapshot to force a match.

The PostgreSQL write adapter runs only in isolated parity tests. A global PostgreSQL cutover is intentionally blocked. Source reviews, file publication, synchronous worker callbacks and remaining workspace administration still depend on SQLite. Move those workflows in coherent groups, including transactions and trigger behavior, before enabling PostgreSQL as a live writer. Replace the local migration login with a separate least-privileged runtime role before deployment.

# Phase 3.2C — complete staging snapshot

SQLite remains authoritative. The first six-table import lives in tacit_core. The separate tacit_full schema includes a fresh copy of those records plus all other application tables. Neither schema receives ongoing changes.

- Run `npm run migrate:postgres -- --full` to rehearse in memory.
- With PostgreSQL running, `npm run pg:check` shows full_imported. If true, skip the import. Do not replace existing data.
- On a fresh trusted local target, `npm run pg:import-full` takes a SQLite backup using the backup API, validates it and imports that fixed snapshot. The backup is in data/tacit.db-backup-<uuid>. Secure the backup and the Docker volume like the live database. The direct --full --apply-local path is for local staging only.
- In DBeaver refresh Schemas with F5, then open tacit_full → Tables. Use the Diagram tab to see foreign keys. The public schema is not used. The first snapshot has 33 application tables plus unassigned_documents. SQLite's internal sqlite_sequence is represented through identity counters.
- Rows without project ownership are not assigned to a guessed project. Unassigned documents remain in a separate table. Older plans and interviews retain null project IDs and must stay out of project retrieval.
- Auth/session metadata, stored integration fields and encrypted GitHub values are copied as stored. Never expose these tables to end users. No login is replayed, token decrypted or external service contacted. Review credential storage and invalidate transient session and login state before any application cutover.
- The importer checks source table and column coverage, compares inserted values, validates scoped links and verifies counts before commit. Unknown schema changes fail closed. Empty tables are created too. This is a data snapshot. SQLite triggers, application write semantics, RLS, live synchronization and pgvector are not migrated here. Preserve the SQLite original and both existing schemas for comparison.

# Phase 3.2B — local Docker PostgreSQL

Tacit still runs on SQLite. The Docker database is a persistent staging copy, not a live replica. Keep your SQLite backup and local credentials private.

## Windows PowerShell

Open the Tacit folder on v2. This setup uses Docker Engine and Compose v2 in the Ubuntu WSL 2 distribution. Docker Desktop is unnecessary. The wrapper invokes Docker as root inside WSL. Only use it from a trusted checkout.

1. Run `npm run pg:up`. The first run creates two Git-ignored random passwords and starts PostgreSQL 17 on 127.0.0.1 port 55432. **Leave this terminal open on Windows.** The wait command keeps WSL alive.
2. In a second terminal, run `npm run pg:check`. Verify tacit_stage, tacit_migrator and the server version. The migration role has schema creation access but cannot administer the cluster.
3. For a **new empty** target only, after backing up SQLite, run `npm run pg:import`. If core_imported is true, skip this step. Importing again refuses to replace the schema.
4. Run `npm run dev` as usual for Tacit. This does not change its database.
5. Run `npm run pg:stop` to stop just the staging container. Start again with step 1. The tacit-local_pgdata volume retains the data.

Do not delete the volume or the .env.pg-admin and .env.pg-migrate files. The image initializes roles only on a fresh volume. Recreating password files does not rotate existing credentials. If a connection fails, check Ubuntu is running, Docker is active, and port 55432 is free. Do not expose this database to the network.

## Phase 3.2A — core data rehearsal

Tacit still uses SQLite. This tool copies a read-only snapshot into a new PostgreSQL schema. It never runs Tacit's startup migrations, switches app traffic or syncs subsequent writes.

## Rehearse

Run `npm run migrate:postgres` from the repository root. It reads data/tacit.db, runs SQLite's quick integrity check and creates a disposable in-memory PostgreSQL database using PGlite. The only output on success is a count per table. The copy disappears when the process exits. Use this on a trusted machine with enough memory for the selected data.

## Optional local staging import

Use a separate local PostgreSQL database with a restricted owner account. Treat it as private because the data includes email addresses and document contents. Before a persistent import take and validate a SQLite backup, including pending WAL changes via SQLite's backup API. Stop writers for a final snapshot. Keep the original and the backup.

Set TACIT_MIGRATION_URL in the shell from a secret store. Use a PostgreSQL URL with a numeric loopback address, explicit database name and no query parameters. Run `npm run migrate:postgres -- --apply-local`. This command uses the pg driver. It refuses to reuse an existing tacit_core schema. A fresh target is required for another copy. Connection failures around COMMIT require checking the target before retrying.

## Scope and checks

- Teams, members, projects (excluding Jira email, URL and token), documents, decisions and decision_versions are copied in dependency order. No OAuth credentials or sessions are imported.
- Unassigned documents stay separate in tacit_core.unassigned_documents. Review ownership manually before any later reassignment. No shared default project is inferred.
- Preserve text timestamps, JSON strings, nulls and the original embedding representation. Text and binary embeddings use separate columns until vector search migration. Identity sequences use the higher of the source counter and maximum surviving ID.
- Each inserted row is compared with its returned values. Table counts, project membership and relational constraints are checked before commit. A cross-project source or version edge aborts the transaction.
- This is a staging schema. Application access controls, PostgreSQL role policies, production indexes, triggers, full schema parity and runtime query migration are pending. The row-by-row importer favors verification over throughput. Test a batched importer before large deployments.

## Before any cutover

Reconcile changes since the staging snapshot. Decide how to handle active sessions and encrypted credentials. Validate against a standalone PostgreSQL server, test restore, enforce tenant isolation, compare retrieval results and exercise concurrent writers. Switch only after a final consistent copy and a tested rollback plan. SQLite remains authoritative throughout this milestone.

## Phase 3.2D.7 — route and feature boundaries

No API handler opens a SQLite connection or prepares SQL. The thirteen remaining handlers now request operations from `featureDb()`. It selects the live SQLite adapter in both supported modes. The PostgreSQL feature adapter is exercised explicitly in disposable tests. Never use a verification snapshot to authorize a request or accept a write.

- `featureStore.ts` handles activity, membership, sample projects and sync ownership. The activity feed loads tags for the returned activity IDs in one additional query.
- `deletionSafety.ts` checks dependencies and deletes children before parents in one transaction. Projects with decision version chains return 409 to protect history. Team, project and member access checks run before changes.
- `documentSyncStore.ts` reads a scoped inventory, then publishes changes in one transaction after file reads and embedding work finish. Unknown presence leaves existing versions untouched. A failing insert rolls back earlier replacements.
- `needsReview.ts`, `chatSources.ts` and `sourceReviewAcknowledgments.ts` use the shared statement drivers. Review writes validate project membership and the current flag version. Undo checks reviewer and token. Saved citations still resolve against the original document or saved answer snapshot.
- `workspaceDb.ts` owns the local retrieval pool. Its worker remains a SQLite implementation. The PostgreSQL selector must use the PostgreSQL search path without starting this pool.

Run `node --import tsx --test tests/databaseDependencies.test.ts tests/featureStore.test.ts`. The inventory now has 21 files including driver types, SQLite graph and query implementations, fixture compatibility helpers, schema setup, worker and packaging. The guard is file-based and does not prove that every code path works against standalone PostgreSQL.

### Before enabling PostgreSQL writes

Exercise the application against an isolated writable PostgreSQL instance with SQLite unavailable, a restricted role and pinned transactions. Convert remaining synchronous store consumers to await completion, including scheduler, logging and agent callbacks. Test concurrent claims, review changes, deletion and source publication with multiple connections. Measure per-record citation lookups and batch them if needed. Keep live SQLite and verification data separate until the [cutover gates](database-cutover-audit.md) pass.

## Phase 3.2E — isolated PostgreSQL primary rehearsal

Run `npm run test:postgres` from the repository root with Docker, the project dependencies and Playwright's browser installed. On Windows the harness uses Docker in the Ubuntu WSL distribution. The project and existing Docker staging volume stay in place. No migrations, sign-in or live provider credentials are needed.

1. Build an isolated production copy under the temporary directory. Only application source, configuration and a reference to installed dependencies are included.
2. Launch a disposable PostgreSQL 17 container. Its database lives in memory, its random host port binds to loopback, and it has no host data mount. Create a fresh schema and seed synthetic browser records directly with SQL. No SQLite export is used.
3. Pass the application a random password for a restricted role with table DML and sequence usage. The administrator stays in the harness. Only `postgres-rehearsal` in a temporary browser workspace can select this pool. Misconfiguration fails closed. No request is retried against SQLite.
4. Exercise the production server through Playwright. Check the new project, project switching, saved citations, access boundaries, and a deliberately unconfigured agent. The agent must fail before contacting GitHub. After server shutdown verify its log and the new project independently in PostgreSQL, then dispose of the container and test workspace.
5. Run `npm run test:browser` separately to check the default SQLite path. Avoid running browser harnesses simultaneously because they share Playwright output.

Multi-step writes use BEGIN, COMMIT and ROLLBACK on one checked-out client. A rollback failure discards the connection. Agent progress callbacks coalesce pending snapshots by field, then flush before terminal status. PostgreSQL retrieval bypasses the SQLite worker. Fresh schemas now supply UTC creation dates on teams, members and projects. An existing snapshot is unchanged and must be separately upgraded before promotion.

**Scope.** This checks one application instance and a synthetic workspace. There is no production database switch, replication or migration of real users. Real OAuth, provider calls, external writes, recovery, concurrent schedulers, database failover, large-scale search and backup restoration need separate verification. Keep the default SQLite writer until those gates have been addressed. If the harness is forcibly interrupted, check Docker for a leftover disposable test container before rerunning.

## Phase 3.2F — PostgreSQL concurrency and recovery rehearsal

Run `npm run test:reliability` with the same Docker setup as Phase 3.2E. This integration suite talks to Tacit's live store interfaces in a temporary working directory. It creates its own disposable PostgreSQL 17 instance with synthetic data. It never imports the developer database or accepts a target connection string. The app pool uses the restricted role. Only the fixture administrator can interrupt the fixture's sessions, block new connections and restore backups.

| Exercise | Observed result after fixes |
| --- | --- |
| 12 first-login requests for one synthetic identity | One membership, 12 valid sessions, one successful claim of a single-use challenge |
| 12 simultaneous scheduled starts with identical input | One run. Of 12 completion attempts one wins. A later run succeeds |
| 12 edits of one decision | One new version and 11 conflicts |
| 36 conversation creations split between two projects | 36 distinct IDs and exact project-specific lists |
| Kill a connection during an uncommitted insert | Caller sees failure, no partial row, process survives |
| Block connections and terminate all app sessions | Reads and writes fail without opening SQLite. The same pool reconnects and accepts a write after reopening |
| Restore a custom-format pg_dump into a fresh database | Compared all 34 tables row-for-row and sequence last values. Restricted app role inserted a new conversation above the old maximum ID |

The first run lost five sign-ins to a race, admitted all twelve overlapping starts and crashed on a disconnected client. PostgreSQL now takes a transaction-scoped advisory lock on the login subject before checking for an existing account. Scheduled claims lock the scoped agent row first and recheck identical active scheduled input. SQLite uses its existing immediate transaction. The transaction wrapper listens for connection errors until release and discards broken connections. No failed write is automatically replayed.

In one local run 36 inserts and two list queries took 25 ms together. Dump, restore and verification took 1,757 ms. These are observations on a small synthetic fixture with a six-connection pool, not capacity or disaster recovery targets. The dump is temporary and contains synthetic authentication state. Do not replay live sessions or OAuth attempts during a real recovery.

### Remaining cutover gates

- This is one Node process with concurrent database sessions. Test multiple app instances under sustained load. Measure tail latency and pool saturation with realistic data.
- The overlap guard compares serialized input for an active scheduled run. It cannot recover abandoned jobs or guarantee exactly-once external actions. Add durable job identities, leases and reconciliation before enabling multiple workers.
- A connection lost during COMMIT can leave the outcome unknown. Reconcile by a stable operation ID before retrying a write.
- The restore used a second database on the same server with existing roles. Rehearse encrypted off-host backup, role provisioning, recovery on a clean host and account revocation before promoting real data. Database admission was disabled temporarily, not a host or disk failure.

## Phase 3.2G — cutover and rollback on a copy of actual data

Run `npm run test:cutover` from the repository root with Docker and the same prerequisites as Phase 3.2E. Stop local writers first. The command has no live promotion option and never uses an external database URL. It runs Tacit's database selectors directly without starting Next.js, the scheduler, the PR watcher, model calls or connectors.

### Boundaries

- The source is `data/tacit.db` opened read-only. SQLite's online backup includes committed WAL data. The command compares the original main file and WAL hashes before and after. Concurrent changes invalidate this check. A hash comparison is not a write freeze.
- The temporary directory initially contains a sensitive backup. The disposable baseline removes sign-in sessions, Google challenges and GitHub OAuth attempts, clears Jira tokens and replaces encrypted GitHub grants with empty strings. Names, emails, documents, Chat, logs and other private data remain sensitive. The baseline is **not anonymized**. Do not upload it. An interrupted process may leave sensitive temporary files. Restrict access to the local machine.
- The older three-field assumption dependency key is widened on the baseline only, preserving the ticket and via values. This rehearsal leaves the original schema unchanged. Address the legacy schema explicitly before promoting a real database.
- A new loopback Docker container uses temporary storage, credentials and a restricted application role. The staging volume is not involved. Disposable files and container are removed on normal completion and handled exceptions.

### Rehearsal results

The initial run stopped at the comparison gate because the original dependency key omitted ticket. After the copy-only upgrade, the rehearsal matched 200 rows across 34 PostgreSQL tables, including the separate unassigned documents table. Counts reflect the sanitized snapshot and will vary.

1. Verify the baseline against PostgreSQL and create a separate SQLite fallback from it. Check data, keys and ID counters before accepting writes.
2. Use the PostgreSQL primary to read the workspace and commit a single test conversation. Close the application pool. Verify that the fallback is now stale in exactly the conversation table and its ID counter.
3. Copy only the known test conversation to the fallback with its original ID and timestamp. Refuse any unexpected difference. Repeat the comparison before reopening SQLite and again after SQLite startup.
4. Confirm project and conversation reads match. Create another conversation through the SQLite selector and check it receives a fresh ID.

### Real rollback policy

Before the first write, an unchanged source can be reopened after quiescing the target and validating the snapshot. After accepting writes, the old file cannot safely become primary until all differences are reconciled. Sequence advances alone matter because cancelled PostgreSQL inserts can consume IDs. This drill handles one known insert only. It does not implement reverse replication or general recovery of updates, deletes or external side effects.

Before a permanent cutover, arrange a verified restorable backup, maintenance window, writer freeze, identity reset and connector reauthorization, explicit schema upgrade, full reconciliation and a tested recovery plan for any writes allowed during the rollback window. Production credentials, real OAuth flows, background execution and multi-instance traffic were not tested here.

## Phase 3.2H — persistent local primary

This section supersedes the rehearsal defaults for a promoted installation. The local marker `.tacit-local/primary` selects PostgreSQL across restarts. The application reads `.tacit-local/app` and connects to `tacit` as `tacit_app` on loopback port 55433. Runtime access excludes schema creation and the unassigned documents table. The separate administrator secret is used for bootstrap and maintenance. Keep the entire ignored directory private. Never upload it or include it in a deployment.

- `npm run dev` and `npm start` start the dedicated service and check connectivity before launching Next.js. Windows requires Docker in Ubuntu WSL. A production start also requires a build.
- `npm run pg:live:check` checks the selected role, project reads and an intentional write rollback. No agent is launched.
- `npm run pg:live` starts just the live service and keeps WSL attached. `npm run pg:live:stop` stops the container without removing its volume. Stop the app first.
- Docker Compose project `tacit-primary` uses volume `tacit-primary_primary_data`. Staging on 55432 is independent. Do not use `down -v`, delete the volume, rotate secrets manually or remove the marker to resolve an outage.
- Existing SQLite-only audit, benchmark and staging scripts do not verify the live PostgreSQL dataset. Direct application SQLite calls fail closed on promoted installations. New checkouts and isolated test directories without local state use SQLite.

### One-time migration record

With application writers stopped, `node scripts/primary-service.mjs init` provisions a dedicated service. `node --import tsx scripts/promote-primary.ts --apply-local` is a one-time operation for the unpromoted workspace only. It takes an online backup including WAL records under `.tacit-local/backups/<timestamp>/tacit.db`, verifies a restored copy against schema and every source row, runs integrity and foreign-key checks, and saves a SHA-256 sidecar. It widens the old dependency key and clears login sessions, challenges and pending OAuth attempts only on the import copy. Verified accounts, projects, history, embeddings and connector records are preserved. The original SQLite files and the verified backup remain sensitive.

Promotion checks mapped rows, primary keys, ID counters, application-level results and rollback permissions. It refuses to overwrite an existing target namespace or activate on detected source drift. There is no ongoing replication. Keep writers stopped for the entire operation. A failed partial promotion requires inspection, never a blind reset.

### Recovery

If PostgreSQL is unavailable, restore service access and check the live database first. The SQLite backup is a point-in-time pre-cutover copy. It does not include later PostgreSQL writes. Freeze all writers, back up PostgreSQL, reconcile changes and ID counters and verify a separate restored target before any rollback. Expire restored sessions and pending OAuth state before use. For ongoing protection arrange encrypted off-host PostgreSQL backups and regular restore tests. A local Docker volume and an on-machine SQLite backup do not protect against losing the machine.
