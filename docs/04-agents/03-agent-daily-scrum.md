# Daily Scrum Agent

**Type:** scheduled (node-cron, daily). **Goal:** turn the day's standup
transcript into a concrete progress update on the right Jira ticket(s).

## PRD

- **Trigger:** a daily cron on the agent's `schedule_cron` (see
  [02-scheduling.md](./02-scheduling.md)).
- **Inputs:** the latest standup transcript from the Google Drive folder
  `CRM360/01_Meeting_Transcripts` ([../05-integrations/google-drive.md](../05-integrations/google-drive.md));
  the repo branch + `docs/` in the prepared workdir.
- **Behavior:** read the transcript, understand what was discussed and by whom,
  read the repo/docs for context, **map the discussion to the relevant Jira
  ticket(s)**, then post a progress comment/update on each.
- **Outputs:** a Jira comment per ticket
  ([../05-integrations/jira.md](../05-integrations/jira.md)) and an
  `agent_runs.result` summary with `jira_ref`(s).
- **Non-goals:** it does not close tickets or transition status by default
  (transition is available but off unless configured).

## Flow

The run uses the same saved-decision lookup as the memory preview on the agent
page. It searches the agent's project for exact Jira keys from the transcript
and skips decisions with flagged or unavailable sources. If it finds matches,
it passes the IDs and excerpts of up to eight distinct decisions to the model
for historical context. Today's transcript remains the evidence for today's
updates and any new decisions. The runner discards proposed Jira comments for
keys absent from the transcript.

```mermaid
sequenceDiagram
  participant Cron as node-cron
  participant R as runner.ts
  participant Drive as drive.ts (Drive)
  participant WD as workdir (repo+docs)
  participant CP as claude -p
  participant Jira as jira-comment wrapper

  Cron->>R: fire (queued run)
  R->>Drive: fetch latest transcript (CRM360/01_Meeting_Transcripts)
  R->>WD: prepareWorkdir(branch) — clone/fetch repo + docs
  R->>CP: spawn (prompt + transcript, cwd=workdir)
  CP->>WD: Read/Grep repo & docs for context
  CP->>CP: map discussion → relevant Jira ticket(s)
  CP->>Jira: Bash → jira-comment.ts (post progress update)
  Jira-->>CP: comment url
  CP-->>R: result (tickets updated) + stream-json log
  R->>R: agent_runs.result + jira_ref, status=done
```

See the end-to-end version in [../07-flows.md](../07-flows.md) and the demo Drive
corpus in [../08-demo-data.md](../08-demo-data.md).

## Offline retrieval benchmark

Run `npm run eval:scrum-memory` with Xenova/all-MiniLM-L6-v2 already cached locally.
The script disables model downloads and uses a disposable SQLite database. No agent runs.
Nine synthetic standups have six relevant decision references. Each decision counts
once per standup. Precision measures how many suggestions belong, recall how many
relevant decisions were found. Empty results earn no extra hits.

| Method | Precision | Recall | Errors |
| --- | --- | --- | --- |
| Exact keys (live) | 5/5 | 5/6 | PAY-7 needs a rule saved under PAY-4 |
| MiniLM cosine at least 0.4 | 5/6 | 5/6 | Missed payment retries in a two-topic update and suggested them for reminder emails |
| Union | 6/7 | 6/6 | Suggested payment retries for reminder emails |

The semantic experiment embeds decision text and whole standups. It enumerates
all fixture keys through the same eligibility filter. Keep the fixture within
the eight-result cap and update the key list when adding candidates. The threshold
is exploratory. The email case was sharpened after initial testing to expose a
false match. These development examples cannot estimate production accuracy.
Keep live matching exact until a separate evaluation covers more confusing cases.

## Human approval for Daily Scrum decisions

Open **Decisions → Daily Scrum · Awaiting approval**. Compare the proposal
with the saved standup before choosing **Approve & save** or **Reject**.
Jira comments are independent and still post during the run.

The runner stores proposals separately from decisions so existing Chat, search
and Scrum decision readers cannot accidentally include pending or rejected rows.
Each proposal references its project, run and a snapshot of the input transcript.
Only ticket keys in the transcript are retained, falling back to the filename.
An identical title and decision from the same named transcript and contents
will not reappear after rejection. Changed evidence can prompt a new review.
Existing decision titles are skipped within the project.

Approval inserts the saved payload and records the reviewer, timestamp and
decision ID in one SQLite transaction. Rejection records the reviewer and time
without publishing. Both are final. The session supplies the project and member.
Any selected project member can review under the existing demo session model.
This does not provide production identity verification. Transcript snapshots
remain in SQLite after review, so plan access controls and retention before
using sensitive standups. Existing decisions are unchanged.
