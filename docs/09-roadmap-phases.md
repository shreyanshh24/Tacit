# Roadmap — build phases

The current hardening and product roadmap applies to branch **`v2`**.

## Phase 0 — Local reliability checkpoint

Project-scoped sync, retrieval, and citations are covered by isolated SQLite
tests. Decisions and saved answers retain their source versions, and the project
review queue keeps acknowledgments alongside the original history. The upgrade
rehearsal used the schema from `b7e8664` with synthetic documents, decisions, and
chat history, plus an early review row without an undo token. Reopening the
database preserved those records. The read-only audit reported one deliberately
seeded legacy source, which still needs human review before quarantine.

The Verify Tacit workflow runs the tests, TypeScript check, and production build.
Use the [browser checklist](./11-phase-zero-smoke.md) when changing source history
or project access. [Hosted deployment security](./10-security.md) is a separate milestone.

## Phase 1 — Shared project memory

1. Start with a read-only decision preview for Daily Scrum. Use exact mentioned
   Jira keys, the active project, and durable decision IDs. Keep retrieval bounded
   so results are reproducible and the context budget is visible. Reuse that
   lookup during Daily Scrum runs.
2. Evaluate the preview against synthetic standups and record retrieval misses.
   Compare exact ticket matching with semantic retrieval before introducing a
   new storage or orchestration layer.
3. Design an approval flow for proposed findings before writing them to shared
   memory. Record provenance from the run, source, project, and reviewer.

The first preview is available on the Daily Scrum agent page. It accepts a
single Jira issue key and returns up to eight recent decisions that explicitly
reference that key. Results link to the decision log. Decisions with a source
review flag or an unavailable exact citation are excluded. This preview is an
evaluation surface for project memory and runs without a model call.

During a run, Daily Scrum looks up the Jira keys mentioned in the standup using
the agent's saved project. It adds up to eight distinct decisions across the
mentioned tickets to the model's existing prompt, newest first. The decisions
provide historical context for interpreting today's transcript. The runner
checks each proposed Jira update against the keys actually mentioned.

The Tester Ticket Agent now uses the same lookup for its single configured
Jira key. Approved Scrum decisions can inform test generation. Pending and
rejected proposals stay outside the decision log.

The PR Security Agent shares this lookup for exact keys from the selected
PR title and head branch. All three agents now read project decision memory.
The next evaluation should check the relevance of the retrieved decisions
and whether generated reports disclose private context.

Tester outcomes now have a separate approval queue in Decisions. Approved
Jest reports are shared by exact issue key across the three agents. Evaluate
the coverage of real tool output before expanding to other test frameworks.

## Phase 1.5 — Project repositories and identity

[Google sign-in](google-sign-in.md) provisions a private workspace. Owners
can [connect GitHub](github-connection.md) and select a repository per project.
Validate with two real installations before rollout. Next, isolate agent execution,
introduce project roles and distinguish the requesting user from the credential
used to publish each review.

## Phase 1.6 — Local provider verification closed

Daily Scrum and Ticket Tester share the Claude Code and Antigravity adapters.
PR Quality supports Antigravity test selection and local execution for a trusted
revision. PR Security runs on Claude Code or Antigravity via `AGENT_PROVIDER`. See [provider limits](agent-providers.md).
PR Quality also [checks changes against saved decisions](pr-decision-check.md).

The isolated Ticket Tester browser runs produced eight passes and then seven
passes plus one failure after a deliberate boundary change. Independent Jest
reruns matched the pending reports. The broken source stayed unchanged.
GitHub and Jira were simulated for those two runs.

The [real draft PR review](https://github.com/shreyanshh24/Tacit/pull/2#issuecomment-8074841494)
selected one file and reported four passes against commit `f8aef78581a3`.
That run took 107 seconds end to end. It used process-only trust and no
decision retrieval. No per-stage latency breakdown was measured.

Local closeout on the v2 working tree

| Check | Result |
| --- | --- |
| `npm test` | 145 passed, zero skipped on rerun with Windows link permissions |
| `npx tsc --noEmit --incremental false` | Passed |
| `npm run eval:scrum-memory` | Completed. See the Phase 2 baseline below. |
| `npm run lint` | Outstanding 6 errors and 3 warnings including React effect and Gemini typing issues |

This checkpoint covers the local workflow. Hosted execution isolation, broad
runner compatibility and migration of PR Security remain separate work.

## Phase 2 — Decision knowledge graph (connected decisions)

Phase 2.5 adds [assumption warnings](phase-2-decision-graph.md#phase-25--rechecking-assumptions)
on the latest decision. Removing a Jira link clears warnings that depended
only on that path. Direct matches remain visible.

Phase 2.4 added [one-hop Jira retrieval](phase-2-decision-graph.md#phase-24-connected-decisions)
with direct-first ranking, project isolation and a separate related-context budget.

Phase 2.3 added [explicit supersession](phase-2-decision-graph.md#phase-23-decision-versions)
in Decisions and current-version selection in shared agent memory.

Phase 2.2 added automatic SQLite ticket links and a
[side-by-side benchmark](phase-2-decision-graph.md#phase-22-indexed-comparison).

Phase 2.1 measured [current exact-ticket retrieval](phase-2-decision-graph.md#phase-21-local-measurements)
at 1,000, 10,000 and 100,000 relationships. Reproduce with `npm run bench:retrieval`.

Start with a [read-only, project-scoped decision lookup](phase-2-decision-graph.md).
Measure relevance, latency and prompt size before connecting additional agents.
The original v2 refactor numbering below is historical.

## Later milestones

Before inviting real users, enforce project roles and test all integration and
agent permissions across accounts. Keep personal workspaces private by default.


Measure retrieval and citation quality before changing the retrieval stack.
Introduce authenticated tenant access, isolated execution, scoped credentials,
and write approval before a hosted team pilot. Add read-only MCP access once the
same access controls can be enforced for external clients.

## Original v2 implementation plan

The phases below describe the earlier v2 refactor and retain its original numbering.

### Phase 1 — Docs + architecture

- **Scope:** this `docs/` set — product overview, current + target architecture,
  data model, chat-router design, agent designs, integration designs, PRD,
  flows, demo-data, security.
- **Acceptance:** docs cross-link and accurately reflect the current code and the
  v2 plan; root pointer files redirect here.

### Phase 2 — Chat router + collapse surfaces

- **Scope:** `POST /api/chat` with the hybrid router (forced mode + generateJSON
  classifier); refactor route logic into `lib/handlers/*.ts`; `chat_conversations`
  / `chat_messages` tables; shared Bubble/message-list; collapse nav to **Chat +
  Agents**; move Activity/Settings to the TopBar menu.
- **Acceptance:** a single Chat thread routes to all capabilities; memory/foresight
  stream with `__SOURCES__`; assumptions/decisions render as cards; turns persist.
  See [03-chat-router.md](./03-chat-router.md).

### Phase 3 — Integration libs + agent infra

- **Scope:** `lib/jira.ts` write helpers (`jiraComment`/`jiraTransition`),
  `lib/github.ts` (PR data + `prepareWorkdir`), `lib/drive.ts`; `agents` /
  `agent_runs` tables; `lib/agents/runner.ts` (`claude -p` spawn + stream-json →
  log); `lib/agents/scheduler.ts` (node-cron singleton); `scripts/agent-tools/*`
  wrappers; `POST /api/agents/[id]/run`; `/agents` UI.
- **Acceptance:** an agent can be created, run ad-hoc, and stream a live log;
  runs persist with the `queued→running→done|failed` lifecycle. See
  [04-agents/00-overview.md](./04-agents/00-overview.md).

### Phase 4 — The three agents (Tester first)

- **Scope:** [Tester](./04-agents/04-agent-tester.md) →
  [Daily Scrum](./04-agents/03-agent-daily-scrum.md) →
  [PR Security](./04-agents/05-agent-pr-security.md).
- **Acceptance:** each agent completes a real run and writes `agent_runs.result`
  plus a Jira/PR comment.

### Phase 5 — Real CRM360 module + planted-vuln PR

- **Scope:** replace the CRM360 husk with a small real TS module + Jest tests, and
  open a PR carrying a planted vulnerability — wired so Tester and PR Security run
  end-to-end. See [08-demo-data.md](./08-demo-data.md).
- **Acceptance:** Tester generates/runs real tests and reports a verdict; PR
  Security finds the planted vulnerability and comments on the PR.
