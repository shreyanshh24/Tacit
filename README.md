# Tacit — a company that never forgets

AI-powered organizational memory + autonomous agents. Tacit reads a team's work
history (Jira tickets, Google Drive docs, meeting transcripts, repo docs) and
turns it into a queryable brain that remembers *why* decisions were made,
surfaces hidden assumptions, and runs grounded pre-mortems. It also runs
**agents** for Daily Scrum, Ticket Tester, PR Quality and PR Security.
See [agent providers](docs/agent-providers.md) for the execution and trust settings.

Two surfaces: **Chat** (auto-routed memory / foresight / assumptions / decisions
/ capture) and **Agents**.

To put it online for free, follow [Deploy on Vercel](docs/deploy-vercel.md).

## Prerequisites

- **Node.js 20+**
- Sign in to Claude Code or Antigravity CLI for Daily Scrum, Ticket Tester and PR Security.
  Chat has its own [AI gateway configuration](docs/ai-gateway.md).
- Install **Git** and **GitHub CLI** (`gh`) for GitHub-backed workflows.
  Verified users [connect a GitHub App](docs/github-connection.md) in Settings.
  Only legacy demo projects use the machine's `gh auth login`.
- **A Jira Cloud API token** (optional but recommended for the demo) —
  <https://id.atlassian.com/manage-profile/security/api-tokens>.
- Configure a Gemini key for Gemini chat or the default PR Quality review.
  With `AGENT_PROVIDER=antigravity`, PR Quality uses Antigravity instead.

## Setup

```bash
# 1. Install dependencies (native modules for embeddings + SQLite)
npm install

# 2. Create .env.local (see keys below)

# 3. Warm the local embedding model (first run downloads ~25MB)
npm run setup

# 4. Start the app
npm run dev            # http://localhost:3000
```

### `.env.local`

```bash
# Google sign-in (OAuth web client ID, separate from the Gemini key)
GOOGLE_CLIENT_ID=YOUR_WEB_CLIENT_ID.apps.googleusercontent.com

# Chat and memory generation. Restart after changes.
LLM_PROVIDER=gemini                 # default, or claude / openai
# LLM_FALLBACK_PROVIDER=openai      # optional server-wide Gemini fallback
# OPENAI_API_KEY=                   # server only
# OPENAI_MODEL=                     # Responses API model supporting JSON and streaming
# CLAUDE_BIN=claude                 # override if `claude` isn't on PATH

# Server-wide agent setting. See docs/agent-providers.md for PR Quality.
AGENT_PROVIDER=claude              # or antigravity
# AGY_BIN=agy                      # absolute path to agy.exe if needed
# CLAUDE_FAST_MODEL=claude-haiku-4-5-20251001   # cheap model for routing

# Legacy demo projects only. Verified projects ignore this map.
# Run gh auth login on the server, restart Tacit and check Settings → GitHub repository.
# The old CRM360_REPO setting is ignored. Local-only document sync still works.
TACIT_SOURCE_REPOSITORIES='{"1":"your-org/project-a","2":"your-org/project-b"}'

# Where the Daily Scrum agent watches for transcripts (default shown).
TRANSCRIPTS_DIR=./data/transcripts

# Jira Cloud connection (fallback for any project without an in-app connection).
JIRA_BASE_URL=https://your-site.atlassian.net
JIRA_EMAIL=you@example.com
JIRA_API_TOKEN=ATATT...

# Required for Gemini generation or Gemini diff-only PR Quality review:
# GOOGLE_API_KEY=AIza...
# GEMINI_MODEL=gemini-2.5-flash
```

## First run in the app

1. [Configure Google sign-in](docs/google-sign-in.md), sign in, then create or select
   a project. Existing demo workspaces are never assigned by matching email.
2. **Connect Jira** (Chat empty state or `/jira`) and **import issues** so the
   board is in memory.
3. **Sync knowledge sources** using **Settings → Sync sources** as the project owner.
   Put local documents in `data/projects/<project-id>/docs/` and meeting transcripts in
   `data/projects/<project-id>/transcripts/`. To import the bundled CRM360 snapshot,
   copy only the relevant files from `data/crm360/` into those project folders.
   Connect GitHub and save the repository in Settings.
   Tacit reads Markdown under `docs/` on its `main` branch.
   Sync updates searchable documents and preserves existing decisions. Decision
   extraction is a separate action in the Decisions view.
   Existing imports stay in memory. If you previously used the shared sync,
   review those records before using the project with real data.
4. **Chat**: click **💡 Prompt ideas** for categorized examples, or just ask.
   Chat auto-routes to memory / foresight / assumptions / decisions / capture.
5. **Agents** (`/agents`) supports Ticket Tester, PR Security, Daily Scrum and
   [manual PR Quality reviews](docs/github-connection.md#pr-quality).

## Audit older shared imports

Run `npm run source-audit` from the project checkout. The command opens the
local database read-only and reports candidate document IDs, recorded project
IDs, source paths, and counts of exact copies in other projects. It leaves out
document text. An old path or an identical copy can be legitimate in both
projects. Transcript paths may also predate explicit source tracking, so verify
the source belongs to the project before changing its visibility.

Once you confirm a document is misplaced, hide that specific copy and retain
the original row. Replace the example IDs with those from the audit report.

```bash
npm run source-audit -- quarantine 100 42
npm run source-audit -- restore 100 42
```

Use `unscoped` in place of a project ID for a candidate with no recorded project.
Quarantine excludes the document from future retrieval and decision extraction.
Quarantine does not transfer the document to another project.

**Re-extract from memory** adds decisions from new or updated sources without
replacing saved decisions or their reviews. Tacit skips source text it already
processed successfully and retries failed sources on the next run. Each new
decision keeps the source path when available and the ID of the document that
was analyzed.

Click a source label in Decisions or on a decision card in Chat to open the
saved document in Tacit. Older path-only references open when exactly one
document in the project matches. Tacit explains when a source is missing,
quarantined, or ambiguous.

When source sync imports changed text, it keeps any earlier copy cited by a
decision. The source panel labels that copy as an earlier version. Search and
re-extraction use the current copy. Older decisions that saved only a path still
open the current document when the path identifies a single match.

When a successful source scan confirms a previously synced file is gone, Tacit
removes it from search and re-extraction. Decisions can still open the exact
copy they cited. The source panel shows that the file was deleted and the date
sync confirmed it was missing. If the file returns, the panel shows the cited
copy as an earlier version. An incomplete GitHub listing fails the sync before
it changes memory, and a listed file whose content could not be read stays available.

Sources in saved Chat answers open the text saved with that answer. Updating or
deleting a file during sync leaves that text available in Chat. Older answers
that saved only a path show the source as unavailable when Tacit has no exact copy.

Jira re-imports also keep the exact ticket version cited by a saved decision.
Search uses the latest imported ticket, and re-importing an unchanged ticket keeps
its document ID.

For tickets you have verified were deleted in Jira, open **Confirm deleted Jira
tickets** under **Import issues into memory**, enter the issue keys, and run the
import. Tacit checks the keys with the project's Jira connection before removing
them from search. Decisions keep their cited text and show when the deletion was
confirmed. An ordinary import leaves tickets omitted from Jira's results alone.
Saved Chat citations also show the confirmation date, even when their text is the
only copy Tacit retained. For a previously removed ticket with no recorded date,
confirm it again to record the date of that check.

Run `npm run source-audit -- history` to flag previously saved decisions and
assistant messages for review. The report identifies the project, saved record,
and source path without exposing answer text, decision text, or source contents.
It checks decision references, saved answer context, and decision cards in chat.
The command opens the database read-only, and flags are recalculated each time.

- `quarantined-source` means the matching documents in that project are all quarantined.
- `possible-shared-source` means a legacy candidate matches, but the source may be
  legitimate or the same path may refer to several documents.
- `legacy-path-only` means the saved path looks like a legacy import and the
  corresponding document or saved version could not be found in that project.

A document in an answer's context may not have been cited or used by the model.
The coverage counts show records with no project and scoped records without usable
references. The audit cannot infer sources from answer wording alone.

In Tacit, open **Review sources** on a flagged decision or assistant message to
see the source path, matching document IDs when available, and why the source
was flagged. The saved text stays visible, and the flags refresh the next time
you load the decision log or conversation.

After checking the flags, select **Mark reviewed**. Project members can see who
reviewed the current set of flags and when. The acknowledgment is stored
separately from the answer or decision. It leaves the flags visible and has
no effect on source quarantine. If the current flags differ from those that
were reviewed, the record asks for another review.

Open **Needs Review** in the sidebar to see flagged decisions and saved chat
answers still awaiting review in the active project. Select an entry to open
the saved record. The list uses the shared project acknowledgment and reflects
any changes when reopened.
Switch to **Reviewed** to find decisions and answers whose current flags were
acknowledged, with the latest reviews first. Each entry shows the reviewer
when available and the review time in UTC.
If you marked an item reviewed by mistake, select **Undo Review** beside it.
This removes your acknowledgment and sends a still-flagged item back to
**Needs Review**. The original record and its sources stay intact.

## Agents


- **Ticket Tester** — clones a branch, generates & runs the ticket's tests, posts
  a pass/fail verdict to Jira. Live view shows each test as a pass/fail card.
- **PR Security Review** — watches a branch; when a PR targets it, reviews the
  diff for vulnerabilities and comments on the PR. Live view shows finding cards.
- **Daily Scrum** — watches a transcripts folder; a daily scan (or "Check for new
  transcripts") processes each new transcript in its own run: posts a progress
  update to every ticket mentioned and logs any decisions to the project.

For PostgreSQL, leave `npm run worker` running in a second terminal. The web server
submits jobs and the worker executes them, even while the website restarts.
The cron scheduler and PR watcher still submit work from the web server.
SQLite runs agents directly. See [agent queue operations](docs/agent-queue.md).

## Tech

Next.js 16 (App Router) + TypeScript + Tailwind · PostgreSQL 17 / SQLite (`better-sqlite3`) ·
local `Xenova/all-MiniLM-L6-v2` embeddings + cosine search · generation via the
Claude Code, Antigravity and Gemini · Jira REST v3 · GitHub App and `gh`.

## Full documentation

See **[docs/README.md](./docs/README.md)**.

## Local database

Promoted installations use persistent local PostgreSQL. Run `npm run dev` to start the service and Tacit, then `npm run pg:live:check` to verify it. On Windows the service uses Docker in Ubuntu WSL. New checkouts without local promotion state still use SQLite. The earlier `pg:up` and `pg:verify` commands operate on a separate staging database. See [operation and recovery](docs/postgres-migration.md).

### Vector retrieval experiments

Run `npm run bench:pgvector` for the isolated size sweep and `npm run bench:pgvector -- --sensitivity` for the reordered 10,000-document run. See [retrieval speed and evidence quality](docs/pgvector-evaluation.md) for prerequisites, results and limitations.
