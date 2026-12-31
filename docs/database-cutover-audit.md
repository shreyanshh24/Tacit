# Phase 3.2D.6 — database dependency audit

**Phase 3.2D.7 update** — The 13 route files below now use stores. The original inventory and counts are retained as the D.6 baseline. See [the migration notes](postgres-migration.md) for remaining release gates.

**Decision: keep SQLite authoritative.** PostgreSQL is a separately imported snapshot. A successful comparison does not redirect the next write. Switching only some operations could leave a user reading old Chat history or a scheduler running stale jobs.

## Evidence from the local v2 rehearsal

- `npm run pg:verify` passed application-level comparisons including 4 teams, 5 projects, 16 conversations, 52 messages, 8 documents, 4 searches, 5 decisions, 3 agents and 4 runs. The snapshot had no scheduled agents, proposals, outcomes, Jira connections or assumption warnings. Empty results do not establish behavior on populated tables.
- `npm run pg:audit` compared 203 PostgreSQL rows across 34 tables, including unassigned documents. **Exit 1** for one difference in login_challenges. Each side contained one expired challenge and zero active challenges. No other mapped data, primary key, ID sequence or SQLite integrity issue was reported. Keep the signal visible. Never restore a stale nonce to make the check green.
- Both commands open SQLite read-only without startup migrations and use a repeatable-read, read-only PostgreSQL transaction. Use `npm run pg:up` before checking and `npm run pg:stop` afterwards if initially stopped. No import is needed. The snapshots are independent. Pause writers for an authoritative comparison.
- The full audit compares mapped field values in primary-key order in batches of 128 target rows. It checks ID allocation against SQLite high-water marks, including deleted IDs. It assumes ordinary ascending unit sequences and the staging schema conventions. It does not verify every index, foreign key, default, trigger, privilege, logical orphan or concurrent transaction. Sequence state can change outside a snapshot.

## Runtime inventory

Run `node --import tsx --test tests/databaseDependencies.test.ts`. See [the inventory](../scripts/databaseDependencies.ts) for exact filenames. It checks root source files, app, components and lib for common driver references and call patterns. The 42 files include type imports, adapters and configuration. Adding a dependency in an already listed file, indirect wrappers or SQL dialect differences still require review.

| Area | Remaining work before enabling PostgreSQL |
| --- | --- |
| 13 API route files | Move activities, comments, tags, team and member management, project deletion and sample creation, conversation citation enrichment, decision review, source reviews and source sync behind scoped stores. |
| 18 feature helpers | Trace activity authorization, review acknowledgments and undo, historical citation lookup, decision links, assumption state, source reconciliation, agent memory and retrieval. Separate SQLite compatibility helpers from live entry points. |
| 9 store and driver files | Keep SQLite implementations for local use. Replace live SQLite-only selection in workspaceDb with a single explicit backend choice for authentication, sessions, Chat, memory, decisions and operations. Await transaction completion before reporting success, including usage writes and approval state. |
| Worker and build configuration | retrievalWorker.mjs opens a SQLite file independently. Bypass it in PostgreSQL mode until a PostgreSQL retrieval path passes equivalent ranking and isolation tests. next.config.ts packages the native dependency. |
| SQL semantics outside the driver scan | Exercise JSON membership vs PostgreSQL arrays in approvalStore, jiraStore, decisionExtractionStore and postgresGraph. Verify trigger equivalents including connectorStore link cleanup and decision extraction link updates. |

The SQLite startup code also performs migrations. PostgreSQL needs its own versioned schema changes before opening the app. Review scripts separately. Import, snapshot comparison and shared-source audits intentionally read SQLite. Benchmark/evaluation seeds and e2e fixtures are SQLite-based and need a second backend run before claiming PostgreSQL coverage.

## Safety changes

Unsupported TACIT_DB_MODE values now fail even on cached getDb calls. The supported values remain sqlite and verify-postgres. Verification compares selected reads. Live authorization and writes stay in SQLite.

Demo member removal checks both team and target. Project, team and member deletion checks run inside the same immediate transaction as the deletion. A conflict returns HTTP 409 for protected dependencies such as Chat, agents or reviewer history. Linked Google accounts block team removal. Existing deletion of eligible content such as project documents and decisions remains destructive. This is not an archive or recovery feature.

## Release gates in order

1. Move remaining route and helper operations behind the stores. Test both implementations against temporary populated databases, including a wrong-team request, rollback after a failed write and a deleted source. Test with the SQLite file unavailable in PostgreSQL mode.
2. Rehearse on disposable standalone PostgreSQL with a restricted application role separate from the migration role. Check graph updates, simultaneous approvals, agent claiming across two app processes, provider usage persistence and connector permission failures. Verify secrets stay server-side.
3. Pause requests, sync, scheduler and workers. Drain runs. Take consistent backups and prove restoration. Import into a fresh target, compare all durable data and resolve every unexplained difference. Define and test an explicit session reset for the cutover, including OAuth attempts and login challenges. Require fresh sign-in. The current audit compares those tables literally.
4. With writes still paused, verify isolated reads, citations and team boundaries. Enable one writer only. Before any new writes, rollback can use the untouched SQLite source. After PostgreSQL accepts writes, freeze again and reconcile those changes before switching back. No automatic reverse replication exists.
