# PR Security Agent

**Type:** polling and manual. **Goal:** when a pull request targets `main`, review
the diff for security vulnerabilities and post a security report as a PR comment.

## Project decision memory

Once the runner selects a PR, it extracts exact Jira keys from the GitHub
title and head branch. For example, a title mentioning PAY-4 and a branch
named fix/OPS-7-retry allow decisions for PAY-4 and OPS-7. PAY-40 remains
unrelated. Keys found only in the diff, base branch, other PRs or manual
overrides do not expand the lookup. An explicit PR missing from the open
list stops the review. Unassigned agents cannot run.

The runner reuses the Scrum and Tester lookup. It takes up to eight distinct
recent decisions across all matching keys, with at most 500 characters of
decision text per entry. Pending or rejected Scrum proposals, flagged records
and unavailable exact citations are excluded. The log records the match count.
No additional GitHub or model requests are needed.

Past choices are context for understanding design intent. The review must
rely on current code. Keeping private history out of comments is a prompt
instruction, not enforced redaction. PR authors can influence which ticket
keys are selected. Restrict this feature to trusted demo repositories until
repository access and outbound review controls are enforced.

## PRD

- **Repository** comes from the saved project via `TACIT_SOURCE_REPOSITORIES`.
  The watcher tracks each PR number separately by agent and repository.
  The server uses its authenticated GitHub CLI.
- **Trigger** comes from the watcher polling open PRs every 20 seconds for
  enabled agents. It passes the matching PR number to the runner. Deduplication
  is per agent and PR number, so a new commit alone does not trigger a repeat.
  Run now uses the highest-numbered returned open PR targeting the configured
  base branch (default main) unless the saved config specifies a number.
  The manual run route ignores request bodies. There is no webhook in this flow.
- **Inputs:** the PR diff and changed files
  ([../05-integrations/github.md](../05-integrations/github.md)).
- **Steps:**
  1. Fetch the PR diff / changed files.
  2. Read the changed files in the workdir.
  3. Run a **security lint** and **reason** about vulnerabilities (SQL/command
     injection, secrets, authz gaps, unsafe deserialization, etc.) — including
     finding **planted** vulnerabilities in the demo.
  4. Produce a structured security report.
- **Outputs:** a **PR comment** with the report
  ([../05-integrations/github.md](../05-integrations/github.md)) plus
  `agent_runs.result` (`{findings[], severity}`, `pr_ref`).
- **Tools:** `Read, Grep, Glob, Bash` (Bash runs the linter + the `gh` CLI /
  `pr-comment` wrapper). See [01-runtime-claude-p.md](./01-runtime-claude-p.md).

## Flow

```mermaid
sequenceDiagram
  participant Trig as PR→main trigger
  participant R as runner.ts
  participant GH as github.ts
  participant WD as workdir (PR branch)
  participant CP as claude -p
  participant PC as pr-comment wrapper (gh)

  Trig->>R: run {prNumber}
  R->>GH: fetch PR diff + changed files
  R->>WD: prepareWorkdir(PR branch)
  R->>CP: spawn (prompt: review diff, cwd=workdir)
  CP->>WD: Read changed files
  CP->>WD: Bash — security lint
  CP->>CP: reason about vulnerabilities (find planted)
  CP->>PC: Bash → post PR comment (report)
  CP-->>R: result {findings, severity}
  R->>R: agent_runs.result + pr_ref, status=done
```

The demo repo `Alin-Verma/CRM360` and its planted-vuln PR are described in
[../08-demo-data.md](../08-demo-data.md).
