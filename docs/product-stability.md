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

1. Start now with a trusted sandbox project, non-sensitive documents and a test repository. Run npm run dev. Chat uses LLM_PROVIDER=gemini with GOOGLE_API_KEY. AGENT_PROVIDER=antigravity controls supported agent workflows independently. PR Security still requires Claude Code. Restart after changing .env.local. Use a fresh conversation. Old errors are retained as history.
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
