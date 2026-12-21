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
   so results are reproducible and the context budget is visible.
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

## Later milestones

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
