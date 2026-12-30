# Product stability checkpoint before Phase 2.6

Run from the v2 repository root after npm ci. Use Node 22. The browser suite uses installed Chrome on Windows. On Linux install Chromium with npx playwright install --with-deps chromium.

~~~sh
npm test
npx tsc --noEmit --incremental false
npm run lint
npm run test:browser
~~~

The last command copies application sources into a temporary workspace, builds with Next.js production Webpack, seeds an isolated SQLite database and runs next start on loopback. It supplies a temporary session and synthetic accounts instead of using real Google credentials. It filters server environment variables, blocks external browser requests, shuts down the test server and removes the temporary directory on normal completion or test failure. Playwright diagnostics go under test-results. Builds use the same Webpack option as the verification workflow. Development Turbopack is a separate runtime.

## Coverage by surface

| Surface | Checks |
| --- | --- |
| Chat | Saved assumption cards, malformed records, isolation of a failed message, conversation list failure and recovery |
| Decisions | Empty project, failed list request and recovery |
| Needs Review | Review tabs, failed queue request and recovery |
| Activity | Empty state, failed feed request and recovery |
| Agents | Project filtering, failed request, retry and navigation |
| Agent detail | Actual saved PR Quality report shape, failed agent and run requests, retry, reload, inaccessible agent redirect |
| Jira | Disconnected state distinguished from a failed connection lookup |
| Settings | Member list, failed member lookup and recovery |
| Shared shell | Signed-out page and API access, project switcher failure and reopening |

For an individual case use npm run test:browser -- -g "Quality fixture". Add a failing case before fixing any defect. The suite is deterministic and does not validate real Google consent, model availability, Jira writes, repository execution, authorization on every endpoint or mobile browsers. Tests for provider failures and build-time database side effects are in tests/chatProviderFailure.test.ts and tests/buildImport.test.ts.

## Real testing progression

1. Start now with a trusted sandbox project, non-sensitive documents and a test repository. Run npm run dev. Chat uses LLM_PROVIDER=gemini with GOOGLE_API_KEY. AGENT_PROVIDER=antigravity controls supported agent workflows independently. PR Security follows AGENT_PROVIDER like the other agents (Claude Code or Antigravity). Restart after changing .env.local. Use a fresh conversation. Old errors are retained as history.
2. Save a unique marker with /capture and ask for it using /memory. Open the citation, reload and verify absence in a second project. Test a decision replacement, related Jira path and unlink. Confirm a failed model call is visible and never treated as success.
3. With explicit write authorization, use disposable Jira tickets and a draft PR. Verify the target repository and commit, compare test evidence to an independent run, inspect posted content and check approval history. Stop on any data leak or unintended write.
4. Before a team pilot, isolate untrusted execution, enforce tenant permissions and revocation, rehearse backup and restore, and add monitoring. A passing browser suite is only one release check.

## Personal alpha performance checkpoint

For clear English recall patterns, lib/chatRouter.ts routes directly to project
memory. Explicit modes and slash commands still take priority. Ambiguous requests
retain model classification with an eight-second deadline and memory fallback.
The deadline covers routing only. The answer uses its own provider request.

In development, successful turns log routeMs, prepareMs (handler and metadata),
firstTextMs and totalMs. The last two are cumulative from turn start. Browser
polling and rendering add time. Extraction logs counts, model calls and elapsed
time. The timing fields exclude prompt and document contents.

Extraction overlaps two documents per invocation. Concurrent requests in one
process share pending extraction for the same project, document and content.
Each caller independently checks current eligibility and commits transactionally.
This is not a global concurrency limit. Unchanged content skips model work.

A single local alpha replay of the migration question measured 1 ms routing,
215 ms preparation, 1,087 ms to first server text, 1,566 ms server completion
and 2,780 ms to the completed browser response. A separate isolated Gemini run
saved two synthetic decisions in 1,162 ms and skipped both on repeat. Provider
conditions vary. These observations are not percentile estimates. Repeat using
fresh test projects, report cold and warm samples separately and check answers
against the original sources before treating a latency change as a quality win.

## Chat retrieval benchmark

Run npm run bench:chat with the local MiniLM model cached. Add -- --live to
send one synthetic top-eight prompt per size to configured Gemini. Run from
the repository root. The benchmark opens a temporary SQLite fixture and
never imports project documents. It calls the actual router, embedder, vector
search and memory prompt formatter directly. The question does not use a Jira
key. Timings exclude the HTTP server, activity logging, message persistence,
polling and browser rendering.

The project grows from 100 to 1,000 to 10,000 active rows. Two relevant
migration notes compete with repetitions of 32 short distractor templates.
Each row stores a 384-dimensional MiniLM vector as JSON. Three additional
matching documents are foreign, quarantined or superseded. Each size gets
one initial lookup and 20 timed warm lookups. All 63 returned both relevant
notes in the top eight and excluded the controls. This measures scaling,
not relevance on a varied customer corpus. First MiniLM embedding took 324 ms.

| Active rows | Search median ms | Local median ms | Local p95 ms | Prompt bytes | Gemini ms | Combined ms |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 100 | 6.5 | 9.5 | 10.4 | 2124 | 1067 | 1075 |
| 1,000 | 62.6 | 65.7 | 68.4 | 2151 | 627 | 693 |
| 10,000 | 575.9 | 579.8 | 598.3 | 2151 | 523 | 1126 |

Local includes intent routing, query embedding, SQLite scan, JSON decoding,
cosine scoring, sorting and prompt assembly. Combined uses the final measured
local sample plus a single live generation, so differences in Gemini latency
can outweigh local cost. All three answers mentioned the private beta deadline.
No concurrent load was measured. At 10,000 records the synchronous scan
dominates local time. Compare alternatives against the same result checks
before changing storage or introducing a cache.

## Decision authority and concurrent retrieval

Chat groups replacements by source and decision. It uses the agent tip eligibility
rules and reference audit. A blocked successor leaves the original historical
and the current rule unavailable. This is a prompt safeguard, not proof of a
model's answer. Ticket Tester compares Git HEAD before and after provider
execution. Changed or unknown commits block Jira verdicts and approval proposals.
Matching HEAD values do not certify the contents of an uncommitted working tree.

Run npm run bench:concurrency with MiniLM cached. The harness starts a temporary
loopback HTTP server on an ephemeral port, uses a temporary SQLite database and
measures scan, client request, batch and event-loop delay p95 at 1, 5 and 10
callers. Client and server share the Node event loop. Timings include HTTP
overhead and exclude Next.js, authentication, embedding and generation. Compare
runs on the same machine with similar load. The separate four-case retrieval
check looks for required phrases in prompts. Only --live sends synthetic
prompts to Gemini and evaluates generated phrases. Phrase checks are not
semantic grading. --synthetic skips MiniLM and quality checks entirely.

## Optional worker-thread retrieval experiment

The default remains synchronous. To try two read-only SQLite readers, set
TACIT_RETRIEVAL_WORKERS=1 before starting the Next.js server from the project
root. Unset it and restart to switch back. The asynchronous search path sends
only the project ID, query vector and result limit. The main thread rechecks
active project documents before returning text. The pool accepts up to 32
outstanding requests per instance, rejecting excess work instead of queuing
without limit. This does not move embedding generation or Jira key lookup.

Compare npm run bench:concurrency with npm run bench:concurrency -- --workers.
Use the same BENCH_ROUNDS for both. The worker scan timing includes queue
wait, transfer and hydration. Exact equality is checked against synchronous
results before timing and on the four retrieval cases.

Local Windows sample with MiniLM, 10 warm rounds per condition, 10,000 rows.
All values are p95 milliseconds. The event-loop monitor samples at 5 ms.

| Callers | Sync HTTP | Worker HTTP | Sync event-loop delay | Worker event-loop delay |
| ---: | ---: | ---: | ---: | ---: |
| 1 | 147.0 | 159.7 | 145.8 | 16.1 |
| 5 | 677.2 | 541.0 | 667.9 | 16.2 |
| 10 | 1410.2 | 979.9 | 1400.9 | 16.2 |

These short sequential runs show a responsiveness benefit under contention
and a single-caller trade-off. The worker uses SQLite iteration while the
baseline materializes rows, so the comparison covers both execution paths.
Measure end-to-end Chat and memory use under sustained load before changing
the default. This does not measure provider latency or answer quality.

## Live Gemini Chat evaluation

Run npm run eval:chat explicitly with GOOGLE_API_KEY configured in .env.local.
This uses quota. The standard test:browser command excludes the live spec.
The runner builds a temporary production copy, seeds 10,000 synthetic documents
(four policies and repeated distractors), and sends five fresh /memory turns
per mode via Playwright. Only the server process receives the model key.
Use npm run eval:chat -- --workers-only --cases=false-premise,missing-budget
for targeted retries. Never combine retries with original observations silently.

Time starts at Enter. First is when Playwright detects visible answer text.
Completion includes polling for persisted status and the UI leaving generation.
The first turn after a server start includes MiniLM startup. Prompt routing is
fixed to memory. This is sequential single-user latency, not a load test.
Quality flags are heuristics. Review the synthetic text and individual claims.
A failed turn fails the live spec. Quality flags are reported separately.

### Local Gemini 3.1 Flash-Lite run

First visible / complete in seconds. Original pass stopped at the first 503.
The revised runner continues through 503s. The same eight source IDs in the
same order were retrieved per question across all attempts.

| Question | Sync | Workers | Worker repeat | Targeted worker retry |
| --- | --- | --- | --- | --- |
| Current plan | 2.94 / 3.30 | 2.44 / 2.68 | 503 | — |
| Historical plan | 3.47 / 3.62 | 1.40 / 1.41 | 503 | — |
| Shipping conflict | 2.38 / 2.74 | 11.13 / 11.33 | 1.43 / 1.45 | — |
| MongoDB premise | 3.94 / 4.04 | 503 | 503 | 68.08 / 68.10 |
| Unknown budget | 32.61 / 32.62 | — | 503 | timeout at 121 s |

The synchronous warm median was 3.71 s to text and 3.83 s to completion.
Do not infer worker causality from sequential, uneven provider availability.
On the 68.10 s turn, server preparation took 1.01 s and the provider 66.67 s.
Five HTTP 503s and one timeout prevented a complete comparison. Both current
answers gave the correct plan but cited only the original note on a line that
also explained the later concurrency rationale. The initial phrase checks
missed this, so a dedicated line-level regression was added. No prompt change.

## Gemini 503 recovery and Chat deadline

Unified Chat budgets 30 seconds from server turn start for Gemini answers.
Routing retains its 8-second cap and memory fallback. Routing, prompt preparation,
retry waits and model streaming consume the turn budget. Standalone structured
calls (including extraction) retain their 60-second default per call. Claude,
local capture and decision listing keep their existing behavior.

Only SDK errors with numeric HTTP status 503 qualify for automatic retries.
Each provider call has at most three attempts with 300–449 ms then 600–749 ms
backoff. A delay that cannot fit ends the call. Once any text has been emitted,
a failure preserves partial output and marks the turn failed without restarting.
Retries do not rerun handlers or database writes. Quota and auth errors pass
through without retry. The budget aborts provider requests and rejects late
results. Synchronous work can delay timers, local reads can finish in the
background, and browser polling adds time before a user sees the result.

This trades some slow successes for bounded waiting. The earlier 32 s and
68 s examples would miss this target. Re-evaluate success rate, timeouts,
provider load and visible latency on live runs before tuning the budget.
Offline regression tests in tests/geminiReliability.test.ts simulate provider
failures without sending project data or using quota.

## Claim-level attribution in memory answers

Version metadata now appears separately from retrieved text. Chat identifies
the former document and the current decision's exact backing document. Missing
successor evidence can fill unused slots up to the existing ten-document cap.
There is no filename-based substitution for an unavailable version. The memory
endpoint and saved Chat use the same context builder.

Before saving or streaming new memory text, Tacit checks citation IDs against
the selected sources one sentence at a time. Unknown labels become "(source
unverified)". For a direct replacement with a single matching reason, the
English-language guard can correct an original-only rationale citation when the
reason occurs in the successor text and not the original. Comparisons can retain
both links. The guard avoids guessing between multiple replacements, rewriting
negated statements or transferring a first-change reason to a later version.
This is a narrow text check, not proof that every claim follows from its evidence.
Unmatched paraphrases and contradictory text still need human review.

No extra inference call is made. Sentence buffering can delay first visible
text. Provider first-token measurement is taken before buffering. Existing
saved answers and review history are unchanged.

Use npm run eval:chat -- --cases=current-policy,historical-comparison for a
live diagnostic with synthetic sources. Inspect the issues array and actual
answer for every turn. A completed browser run alone does not certify accuracy.

## Phase 2.5C expanded evaluation set

The previous four-case offline and five-question browser results above are historical.
Both runners now use the same 15 questions in scripts/evalCorpus.ts and the shared
SQLite seed in scripts/evalSeed.ts. Each fixture has 10,000 active documents in
the evaluated project plus three excluded controls. The synthetic noise repeats
32 templates. This is a regression corpus rather than a diverse customer sample.

| Scenario IDs | Expected behavior |
| --- | --- |
| current-policy, historical-comparison | Distinguish the two migration plans and cite their respective versions. |
| conflicting-policy, false-premise, missing-budget | Surface conflicting shipping rules, challenge the MongoDB premise and avoid inventing a budget. |
| exact-ticket, sibling-project | Distinguish PAY-7 from PAY-70. Return the active project's OPS-42 value despite the same key in a sibling project. |
| quarantine, stale-version | Ignore quarantined checkout retention guidance and superseded archive compression guidance. |
| two-sources | Attribute the billing export owner and format to the correct sources in their respective sentences. |
| inclusive-boundary, rollout-status | Include exactly 250 in rebate eligibility. Distinguish staging from production. |
| ownership, explicit-negation, paraphrased-recall | Identify the incident commander, preserve a prohibition and find an inactivity timeout from a paraphrase. |

Run npm run eval:retrieval and npm run eval:retrieval -- --workers with MiniLM
cached. These skip load testing and require no Gemini key. The top eight results
must contain required phrases and exact expected source IDs and content. Forbidden
control markers in any retrieved row fail the run. Worker output is compared with
the synchronous ranking. Both modes passed all 15 cases locally. An independent
check of runMemory also found all 15 expected evidence sets.

For generated answers, npm run eval:chat now attempts up to 30 synthetic Chat
turns across both modes, plus any bounded retries. To limit Gemini usage, run
npm run eval:chat -- --cases=exact-ticket,two-sources,sibling-project for a subset.
The runner emits retrieval and answerIssues separately. Read the per-turn output.
Quality warnings are diagnostic, while transport failures fail the browser test.
A keyword or phrase check can miss an incorrect paraphrase or flag a valid one.
Review disagreement examples manually. Do not interpret the offline retrieval
score as generated-answer accuracy, tenant authorization coverage or a production SLA.
