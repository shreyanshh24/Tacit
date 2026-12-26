# Architecture — current shell and v2 target

## Reading the folders

Tacit is one Next.js app. Read a path under `app/` as a URL. A folder
like `[id]` accepts a value from the URL. The name of the final file tells
Next.js what to do with the request.

| File | Example URL | Job |
| --- | --- | --- |
| `app/agents/page.tsx` | `/agents` | Show all agents in the current project |
| `app/agents/[id]/page.tsx` | `/agents/3` | Show agent 3 and its controls |
| `app/api/agents/[id]/run/route.ts` | `POST /api/agents/3/run` | Check access and start a job |
| `app/api/agents/[id]/runs/[runId]/route.ts` | `GET /api/agents/3/runs/4` | Read the saved state of run 4 |

Follow **Run now** from the detail page to the POST handler. The handler
checks the session's project through `lib/agents/projectAccess.ts` and calls
`lib/agents/runner.ts`. It returns the run ID so the page can fetch updates.
Agents that use ticket memory call `lib/agents/scrumDecisionMemory.ts`.
SQLite finds candidate IDs through `decision_ticket_links` and the lookup
checks the original decisions before adding excerpts to a prompt.

Reusable UI lives in `components/`. Server logic and shared helpers live in
`lib/`. Local SQLite files live in `data/`. Tests use separate fixtures.
The standalone commands in `scripts/` include the retrieval benchmark.

## Current app shell

`app/layout.tsx` wraps the tree in providers and a login gate:

```
SessionProvider
  └─ SourcesProvider
       └─ LoginGate  (Google sign-in or local demo selection)
            └─ [ Sidebar | TopBar | main ]
```

`LoginGate` gates the app until a session exists, then renders the shell.
Clients read the active `{team, member, project}` via `useSession()`.
Server routes must still authorize access independently.

### ASCII component diagram (current)

```
                         ┌──────────────── Browser (React) ────────────────┐
                         │  SessionProvider → SourcesProvider → LoginGate    │
                         │     ┌─────────┐ ┌────────┐ ┌──────────────────┐   │
                         │     │ Sidebar │ │ TopBar │ │ main (page.tsx)  │   │
                         │     └─────────┘ └────────┘ └────────┬─────────┘   │
                         └──────────────────────────────────────┼───────────┘
                                                        fetch()  │
                    ┌───────────────────────────────────────────▼───────────┐
                    │  Next.js route handlers  (nodejs, force-dynamic)        │
                    │  /api/memory /assumptions /foresight /decisions         │
                    │  /api/capture /interviews …                             │
                    └───┬──────────┬──────────┬──────────┬───────────────────┘
                        ▼          ▼          ▼          ▼
                    lib/db   lib/embeddings lib/gemini  lib/retrieval
                   (SQLite)   (MiniLM local) (Gemini)   (cosine search)
                        └── lib/stream · lib/prompts · lib/jira · lib/activity
```

### Shared libs (`lib/`)

- **gemini.ts** — `model` (`GEMINI_MODEL`, default `gemini-3.1-flash-lite`),
  `streamText(prompt, sys?)` → async gen, `generateJSON(prompt, sys?)`
  (`responseMimeType: application/json`), `friendlyGeminiError()`.
- **retrieval.ts** — `search(query, topK=8, projectId?)`, `searchWithVector`,
  `cosineSimilarity`, `formatChunks` (`[source_id] (title — author, ts)\ncontent`).
- **embeddings.ts** — local `Xenova/all-MiniLM-L6-v2`, `embed(text)` → 384-dim
  L2-normalized, `warmEmbeddings()`.
- **stream.ts** — `buildStreamingResponse(prompt, sources)` → `text/plain`
  stream prefixed with `__SOURCES__<json>\n`.
- **prompts.ts** — extraction, memory, assumptions, foresight, interviewQuestions,
  interviewSynthesis.
- **db.ts** — `better-sqlite3` at `data/tacit.db` (WAL); idempotent migrations via
  `applyMigrations()` + `ensureColumn(table, col, type)` guarded by a module flag.
- **session.ts** — cookie `tacit_session {teamId,memberId,projectId}`.
- **activity.ts**, **ingest.ts**, **jira.ts** (READ-ONLY). See
  [02-data-model.md](./02-data-model.md) and [05-integrations/jira.md](./05-integrations/jira.md).

`next.config.ts` declares `serverExternalPackages: ["better-sqlite3","@xenova/transformers"]`.

### Current request flow (Mermaid)

```mermaid
graph TD
  U[Client page] -->|fetch| R[/api/memory · /foresight/]
  R --> E[embed question - MiniLM]
  E --> S[search topK projectId - cosine]
  S --> P[memory/foresight prompt]
  P --> G[gemini.streamText]
  G --> B[buildStreamingResponse __SOURCES__ + text]
  B --> U
  RA[/api/assumptions/] --> AJ[generateJSON] --> DB[(write plans+assumptions)]
```

## v2 target

Nav collapses to **Chat** (default) and **Agents**; Activity + Settings move to
the TopBar menu. A unified `POST /api/chat` classifies and dispatches to shared
handlers refactored out of the existing routes into `lib/handlers/*.ts`
(`runMemory`, `runAssumptions`, `runForesight`, `runDecisions`, `runCapture`,
`runInterviewTurn`). Agents run via `lib/agents/runner.ts` (spawns `claude -p`)
and `lib/agents/scheduler.ts` (node-cron singleton).

### v2 request flow (Mermaid)

```mermaid
graph TD
  C[Chat UI] -->|POST /api/chat| RT[router]
  RT -->|forced mode chip/slash| H
  RT -->|else classifier generateJSON| CL{intent}
  CL --> H[lib/handlers/*]
  H --> GEM[Gemini stream / cards]
  GEM --> C

  AG[Agents UI] -->|POST /api/agents/:id/run| RUN[runner.ts]
  SCH[scheduler.ts node-cron] --> RUN
  RUN -->|spawn claude -p stream-json| CLI[(claude CLI + tools)]
  CLI --> LOG[agent_runs.log live]
  CLI --> INT[Jira / GitHub / Drive wrappers]
```

See [03-chat-router.md](./03-chat-router.md) and
[04-agents/01-runtime-claude-p.md](./04-agents/01-runtime-claude-p.md).
