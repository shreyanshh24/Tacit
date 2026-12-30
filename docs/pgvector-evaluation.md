# Phase 3.3 — retrieval benchmark

**Decision:** pilot exact cosine search inside PostgreSQL behind a comparison switch. Keep the existing search as the reference until real-workload parity is measured. No live database migration or extension installation is part of this benchmark.

## Reproduce

Run `npm run bench:pgvector` for the size sweep and `npm run bench:pgvector -- --sensitivity` for a separate 10,000-document index build with permuted physical order and an extra HNSW search breadth. Run the tests with `node --import tsx --test tests/pgvectorBenchmark.test.ts`. Use the local MiniLM cache and Docker (Ubuntu WSL on Windows). Run without other heavy jobs for timing comparisons.

The runner uses a temporary loopback PostgreSQL 17 container with memory-backed storage, no live data mount, a generated password and synthetic content. The measured image was `pgvector/pgvector:pg17` (PostgreSQL 17.12, vector 1.0.0). Results can change with the image, workload and random HNSW graph construction.

## Method

- Same 15 questions and required evidence as the existing Chat evaluation. Each case must contain all required source IDs, exact text and expected phrases. This measures evidence retrieval only. It does not grade generated answers or check model abstention.
- 100, 1,000 or 10,000 active project documents. The extra documents include about 10% foreign-project noise and exact query matches marked foreign, deleted, superseded or quarantined. Returning any excluded document fails the run. Other noise uses 32 repeated topic/action templates with unique work-item references. MiniLM computes real normalized 384-dimensional Float32 embeddings offline.
- Same client, queries and values. The current PostgreSQL adapter transfers the eligible binary vectors to Node, ranks them, then fetches the top eight documents. The exact pgvector query scans eligible vectors and breaks ties by ID. HNSW searches an approximate cosine index over active documents shared across projects. Project filtering still applies. A higher ef_search asks the graph to consider more options.
- Check EXPLAIN for index use. Approximate trials discourage sequential scans to isolate index behavior, even on small tables. Exact trials prevent approximate ordering. These are separate benchmark tables. The real planner may choose differently.
- One warm-up and four timed rounds per method, rotating order. Each cell includes 60 serial calls on an open connection. Times include result transfer and content lookup, exclude embedding, setup, index creation and LLM calls. Repeated responses must have stable IDs. Recall@8 is the share of the reference top eight IDs returned, averaged over the 15 distinct queries. Top 1 counts matching first results.

## Size sweep

| Active docs | Method | Median ms | p95 ms | Recall@8 | Top 1 /15 | Complete /15 |
| ---: | --- | ---: | ---: | ---: | ---: | ---: |
| 100 | Current | 4.569 | 6.803 | 100% | 15 | 15 |
| 100 | Exact | 1.371 | 1.813 | 100% | 15 | 15 |
| 100 | HNSW 40 | 1.281 | 1.689 | 100% | 15 | 15 |
| 100 | HNSW 200 | 1.341 | 1.932 | 100% | 15 | 15 |
| 1,000 | Current | 35.592 | 92.719 | 100% | 15 | 15 |
| 1,000 | Exact | 2.071 | 5.172 | 100% | 15 | 15 |
| 1,000 | HNSW 40 | 1.817 | 2.905 | 98.3% | 14 | 14 |
| 1,000 | HNSW 200 | 1.800 | 2.640 | 99.2% | 14 | 14 |
| 10,000 | Current | 368.892 | 414.675 | 100% | 15 | 15 |
| 10,000 | Exact | 8.194 | 10.106 | 100% | 15 | 15 |
| 10,000 | HNSW 40 | 2.145 | 3.623 | 45.0% | 0 | 0 |
| 10,000 | HNSW 200 | 2.425 | 3.915 | 57.5% | 2 | 2 |

At 1,000 both HNSW settings missed the sibling-project case. At 10,000 the index took 2.17 seconds to build and added 21.52 MiB. Total storage was 43.42 MiB for the indexed table versus 21.90 MiB for the reference table. The first sweep overlapped some development checks, so absolute timings are indicative. All methods returned eight records per question. Full result counts alone would have hidden the missing evidence.

## Index sensitivity — second 10,000-document run

The second run physically reordered the vector table with a deterministic permutation before building a fresh index, leaving document IDs, query values and payloads constant. It ran separately from the type check. The graph was rebuilt, so the difference cannot be attributed to insertion order alone.

| Method | Median ms | p95 ms | Recall@8 | Top 1 /15 | Complete /15 |
| --- | ---: | ---: | ---: | ---: | ---: |
| Current | 217.450 | 253.856 | 100% | 15 | 15 |
| Exact | 6.167 | 7.146 | 100% | 15 | 15 |
| HNSW 40 | 1.371 | 1.724 | 75.8% | 10 | 9 |
| HNSW 200 | 1.451 | 2.085 | 80.8% | 11 | 9 |
| HNSW 1000 | 3.214 | 4.352 | 93.3% | 13 | 12 |

The widest search missed evidence on false-premise, two-sources and rollout-status. Every result passed the project and availability checks in both runs. The 15 questions and clustered synthetic noise are a small stress test. They do not estimate production accuracy.

## Recommendation

Exact pgvector reduced retrieval time by about 35–45 times at 10,000 documents in these two runs. It matched the reference ID sets and top-ranked documents on every tested question. It still scans candidates, but avoids transferring all their vectors to Node. HNSW's extra speed saved about 3 ms at the widest setting in the second run and lost required evidence in three cases. Avoid enabling it for now.

Next, compare exact pgvector reads against the existing adapter on an isolated representative snapshot, including legacy JSON, missing, zero and incorrectly dimensioned embeddings. Establish a safe backfill and update path, test concurrent readers and multiple project sizes, and verify end-to-end Chat latency independently. Query embedding and model generation can dominate the user-visible wait. The current live image and data were left unchanged.

## Phase 3.3B — exact retrieval pilot

Run `npm run test:pgvector` with Docker available. The test creates a disposable PostgreSQL instance, installs the optional schema, uses synthetic documents and removes the instance. It compares both adapters and checks the number of queries so a silent fallback cannot pass as a successful exact search.

The default remains Node scoring. Only a PostgreSQL primary with `TACIT_VECTOR_SEARCH=exact` selects the new adapter. SQLite and verification mode stay unchanged. Leave the flag unset on the local primary. Its current image lacks the extension. A missing extension, missing table or database error in exact mode is a configuration or service failure and propagates to the caller.

For an isolated pilot, install `scripts/postgres-vector.sql` after the documents schema with a privileged connection in a transaction. Install vector in public and include public on the search path. Grant the application SELECT and DELETE on tacit_full.document_vectors for reads and trigger invalidation. A separate backfill role needs document SELECT and UPDATE for row locking and vector SELECT and INSERT. Call `refreshVectors(client, projectId)` from scripts/refreshVectors.ts once per project. It reads batches of 128, converts valid MiniLM embeddings and rechecks the original bytes or JSON under a row lock. A concurrent edit skips the stale insert. Repeat the refresh after writes. Automatic refresh scheduling remains future work.

The original embeddings remain authoritative. Changes invalidate cached rows and deletes cascade. One scoped SQL statement scores all active documents with embeddings, sorts by cosine distance then document ID and loads only the requested results. Missing cache rows sort first so even a limit of one forces a complete Node search if coverage is incomplete. Zero, malformed and wrong-size source embeddings stay on that compatibility path. Documents without embeddings are excluded by both methods. Disable the flag and restart to revert to Node scoring.

The earlier benchmark used a standalone vector table. Its timings do not measure this adapter's join or the cost of maintaining the cache. Before rollout, compare rankings and latency on an isolated snapshot, test concurrent writes and automate refresh. Include storage overhead for duplicate vectors.

## Phase 3.3C — rehearsal with local project embeddings

Run `npm run test:pgvector:snapshot` with the promoted primary running, Docker available and MiniLM cached locally. Run on a trusted machine. Embeddings can carry sensitive information. The script uses a repeatable read, read-only transaction and releases the primary connection before starting Docker. It copies only project and document IDs, visibility flags and original embeddings into an in-memory Docker database. All names and document bodies are placeholders. The script does not create a persistent snapshot or enable pgvector on the primary.

The rehearsal checks the original fields after backfill, compares stored Float32 values, repeats the backfill to verify no duplicate work and runs the existing and exact adapters on the copy. Each exact search must complete in one query. A changed ID, ordering difference, missing result, cross-project hit, nonfinite score or absolute score difference above 0.00001 fails the run. Invalid active vectors block this rehearsal. Missing embeddings are counted separately.

Observed on the local snapshot of five projects with 3, 0, 2, 1 and 2 active documents respectively

- All eight binary embeddings migrated exactly. No missing embeddings, legacy JSON or archived documents were present. The synthetic Phase 3.3B test covers those compatibility cases separately.
- Fifteen evaluation questions plus eight document vectors, across five projects and limits of 1, 3 and 8, produced 345 ordered matches out of 345. Of those, 276 were nonempty and 69 checked the empty project. Maximum absolute score difference was 6.22 × 10⁻⁸.
- The three-document maximum means only top-1 truncated any results. This measures agreement with existing search, not human judgments of relevance or answer accuracy. Repeat with larger projects before rollout.
- This is a small local rehearsal. It holds the snapshot in memory and runs each document probe against each project. Use bounded sampling and batched copies before applying it to large corpora.

## Phase 3.3D — transactional synchronization

Use `scripts/postgres-vector-sync.sql` after the 3.3B schema in a transaction on a pgvector-capable test instance. The application role needs SELECT, INSERT, UPDATE and DELETE on tacit_full.document_vectors and access to public.vector. Keep the existing backfill for pre-installation rows. The earlier manual refresh instructions apply only to installations without the sync trigger. Keep the live primary unchanged until the cutover rehearsal.

PostgreSQL maintains the derived row in the document write transaction. A reader sees the old pair or the new pair. The trigger decodes Tacit's little-endian Float32 bytes or legacy JSON, validates shape and magnitude, and removes unavailable embeddings. Restoration rebuilds the vector. Physical deletion cascades. If the database cannot write the cache the transaction fails, so callers cannot commit half of an update. Invalid embeddings remain on the original compatibility path. This adds per-write CPU and storage, especially for large imports. Changing embedding model, dimension or byte order requires revisiting the decoder and backfill.

- `npm run test:pgvector` exercises manual migration, including deletion between read and insert.
- `npm run test:pgvector:sync` checks the triggers, ten readers during an uncommitted edit, rollback, 200 reads overlapping 41 updates, visibility transitions, malformed data and deletion in a disposable database.
- `npm run bench:pgvector:chat` builds an isolated production copy, seeds 10,000 synthetic active documents, compares ordered top-eight results on 15 pre-embedded questions and runs five browser turns per method with real Gemini. This requires Docker, Chrome on Windows, cached MiniLM and a configured Gemini key. Provider calls can incur charges. The browser measures Enter to first visible text and Enter to saved completion with the composer ready. Each mode starts a fresh server. The first turn is cold.

### Two production browser runs

The second run used `npm run bench:pgvector:chat -- --reverse`. The order was Node first, then exact first. Both runs returned identical ordered top-eight IDs across all 15 search probes. Times below are milliseconds.

| Measurement | Node | Exact |
| --- | ---: | ---: |
| Search median, runs 1 / 2 | 297 / 313 | 22 / 26 |
| Search p95, runs 1 / 2 | 347 / 357 | 30 / 47 |
| Cold browser completion, runs 1 / 2 | 4310 / 5756 | 3734 / 3925 |
| Warm browser completion median, runs 1 / 2 | 1886 / 3971.5 | 2185 / 1442.5 |
| Pooled warm preparation median | 397 | 136.5 |
| Pooled warm first visible text median | 1884 | 1476 |
| Pooled warm completion median | 1888 | 1493 |
| Completed and passed answer checks | 9/10 | 10/10 |

Warm medians include successful requests only (7 Node and 8 exact). The first run failed its completion assertion on the sibling-project question. Gemini consumed 29.47 seconds before the error and the UI reported the timeout at 30.09 seconds. The second run passed all turns. No evidence of a search failure. The same model took 0.52–10.20 seconds on successful calls. These are small samples, and provider time, local model startup and browser polling affect user-visible results. Do not infer provider reliability or a fixed end-to-end speedup from this test.

The concurrent consistency test used a small synthetic dataset. It checks transaction visibility and rollback, not throughput at production scale. Before deployment measure sustained imports and concurrent searches together at larger sizes and verify backup and restore with the extension installed.

## Phase 3.3E — local PostgreSQL 17 cutover

The promoted installation uses compose.vector.yaml and the named volume tacit-vector_vector_data. The old Alpine container remains stopped with its original volume. The new image uses a separate cluster restored from a logical backup, so the Alpine data directory is never opened with the Debian image. The database name, application credentials and loopback port 55433 are unchanged. DBeaver can reconnect using the existing profile.

The local .tacit-local/vector marker selects this service and exact ranking. Keep the marker, primary marker, credentials and backup private. A fresh checkout without a promotion retains its original database behavior. Use npm run pg:live:check to verify primary access and npm run dev to launch Tacit. Use npm run pg:live:stop to stop the current service.

### One-time procedure for an unpromoted PostgreSQL primary

Do not repeat these steps on a promoted installation. The scripts assume one local PostgreSQL 17 database, the standard Tacit roles, a small dataset, no other clients, and an unused target volume. Stop application writers and disconnect database clients first.

1. Run node --import tsx scripts/promote-vector.ts prepare. This writes a private custom-format pg_dump and checksum under .tacit-local/backups. It restores on loopback port 55434, checks all tacit_full rows and sequence states, installs both SQL migrations and verifies ranking and trigger rollback. A failed preparation leaves the new volume available for inspection. Keep the original primary running.
2. Run node --import tsx scripts/promote-vector.ts switch only after successful verification. The script rechecks the data under a write barrier, stops staging and the old service, starts the upgraded volume on 55433, rechecks the data before enabling application login, and writes the local marker. If the service handoff fails before the marker is created the script attempts to restart the original. If interrupted after marker creation but before login is enabled, check the active volume and manifest before restoring LOGIN for tacit_app as administrator.
3. Run npm run pg:live and npm run pg:live:check. The local cutover verified 34 tables, 17 sequences, 8 vectors and 40 ordered search comparisons before and after handoff.

### Recovery

For a search-only rollback set TACIT_VECTOR_SEARCH=node and restart Tacit. This keeps all new writes on the upgraded database. Remove the override to resume exact search. This switch leaves synchronization triggers active.

For database recovery, stop writers first. The prior volume and pre-switch dump represent the cutover instant only. Do not switch back to that volume after new writes without reconciling them. Preserve a fresh backup of the active service before any recovery. Restore into an isolated cluster and compare rows and sequence states before redirecting the application. The dump contains private data. PostgreSQL roles are cluster-level and must be recreated separately with the local credentials. A local backup does not cover loss of the machine.
