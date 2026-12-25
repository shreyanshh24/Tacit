# Tester Ticket Agent

**Type:** on-demand. **Goal:** given a branch and a Jira ticket, generate and run
tests for the ticket's module and report a pass/fail verdict with feedback. This
is the **first agent built** (see [../09-roadmap-phases.md](../09-roadmap-phases.md))
because it can run for real once a coded CRM360 module exists.

## Project decision memory

Before test generation the runner uses the project saved on the agent and
the exact normalized Jira key. It ignores related keys in ticket text and
project IDs supplied in run overrides. Missing project or invalid key means
no decision context. The same lookup as Daily Scrum excludes flagged and
unavailable sources. It reads at most eight recent decisions, with up to
500 characters of decision text each. Only saved decisions qualify, including
approved Scrum proposals. The runner logs the count and reuses the existing
model call.

For example, a previous retry limit can suggest a boundary test. Current
acceptance criteria and observed test results determine the verdict. These
are prompt instructions. They do not enforce output redaction. Jira and
repository connection selection remain separate from decision retrieval.

## PRD

- **Trigger:** on-demand via **Run now** / `POST /api/agents/[id]/run`, with
  inputs `{ branch, ticketKey }`.
- **Inputs:** the Jira ticket (read via the connector) and the repo branch
  checked out into the workdir.
- **Steps:**
  1. Read the ticket (acceptance criteria, description).
  2. Check out the branch into the workdir (`prepareWorkdir(branch)`).
  3. Locate the relevant module (Read/Grep/Glob).
  4. **Generate** tests for it and **run** them (Bash — e.g. `jest`).
  5. Read the results and produce a **pass/fail verdict + feedback**.
- **Outputs:** a Jira comment with the verdict
  ([../05-integrations/jira.md](../05-integrations/jira.md)) and
  `agent_runs.result` (`{verdict, passed, failed, notes}`, `jira_ref`).
- **Tools:** `Read, Grep, Glob, Bash` (Bash to run tests + the `jira-comment`
  wrapper). See [01-runtime-claude-p.md](./01-runtime-claude-p.md).

## Flow

```mermaid
sequenceDiagram
  participant U as User (Run now)
  participant R as runner.ts
  participant Jira as jira.ts
  participant WD as workdir (branch)
  participant CP as claude -p
  participant JC as jira-comment wrapper

  U->>R: run {branch, ticketKey}
  R->>Jira: fetch ticket
  R->>WD: prepareWorkdir(branch)
  R->>CP: spawn (prompt: ticket + task, cwd=workdir)
  CP->>WD: Read/Grep — locate module
  CP->>WD: generate tests
  CP->>WD: Bash — run tests (jest)
  CP->>CP: read results → verdict + feedback
  CP->>JC: Bash → post Jira comment (verdict)
  CP-->>R: result {verdict, passed, failed}
  R->>R: agent_runs.result + jira_ref, status=done/failed
```

The planted-vuln CRM360 module + Jest tests that make this run end-to-end are
described in [../08-demo-data.md](../08-demo-data.md).

## Sharing Tester outcomes

Open **Decisions → Tester · Test outcomes**. Inspect the run, branch, repository,
command, timestamp and assertion names before approving or rejecting a report.
Approval records who reviewed it and when. Approving a failed test records
that failure. It does not mark the ticket as passing. Jira posting remains
independent. The session still uses demo identities.

A completed run can queue one report. The runner pairs the CLI Bash tool ID
with a structured Jest JSON result for a supported direct command, such as
`npx jest --json --runInBand --silent`. It checks success, failure counts,
assertions and agreement with the verdict. Only complete reports with 1–100
passed or failed assertions qualify. Unsupported commands, skipped assertions,
truncation that prevents parsing, and inferred UI results are ineligible.
The snapshot stores names (240 characters each) and statuses without failure
stacks. Existing run logs are separate and may include raw output.

The report is evidence from the tool stream, not an independent CI attestation.
Branch names can move and repositories can produce misleading output. Before a
hosted pilot, bind reports to commit IDs and a trusted isolated execution service.
Treat test names as potentially sensitive when reviewing.

A conditional update moves a pending report to approved or rejected once.
Approved reports stay separate from decisions. Scrum, Tester and PR review
receive at most three approved runs for matching project and exact ticket
keys, including up to five assertion examples per run. History does not replace
current tests. Rejected reports remain in the audit table and out of prompts.
