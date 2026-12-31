# Switching agent CLIs

Set `AGENT_PROVIDER=antigravity` in .env.local and restart Tacit with `npm run dev`.
Use `AGENT_PROVIDER=claude` or omit the setting to return to Claude Code.
This changes Daily Scrum, Ticket Tester and PR Security for all projects,
including scheduled runs. Chat uses LLM_PROVIDER.

## PR Security

PR Security follows `AGENT_PROVIDER` like the other agents. On Claude it reads the
checked-out PR files agentically; on Antigravity it reviews the unified diff inline
in read-only plan/sandbox mode with no tool use. Both return the same JSON findings
and never modify the checkout.

## PR Quality

Antigravity reviews the diff in a separate empty directory using plan mode and
CLI sandbox restrictions. Gemini remains the diff-only reviewer when the agent
provider is Claude. Neither path automatically approves or merges a PR.

To run tests, inspect the PR and its dependencies first. Get the head commit
with `gh pr view 9 --repo owner/repo --json headRefOid --jq .headRefOid`.
Replace both placeholders in `.env.local` and restart the PostgreSQL worker
with `npm run worker` (or the web server for SQLite). Pull the pinned Docker
image listed in [agent-queue.md](agent-queue.md) first.

```dotenv
AGENT_PROVIDER=antigravity
TACIT_TRUSTED_PR=owner/repo@FULL_40_CHARACTER_HEAD_SHA
```

This process-wide setting enables test execution for that repository and
revision until removed. A new commit or missing setting gives a diff-only
review. Installation and tests default to separate offline Docker containers.
Only enable this for trusted code. Checkout, package downloads and the model
still run outside Docker. Legacy private repositories also need working Git credentials.

Tacit fetches the GitHub PR head into a new directory and checks its SHA.
Antigravity selects up to five existing JS/TS test or spec files from up to 500
candidate paths. Tacit uses Node's test runner or a root Jest dependency.
Projects with dependencies require a supported public npm package-lock.json. Installation
uses npm ci with lifecycle scripts disabled. Native builds, other runners and
custom setup steps may require further support. Missing reports and setup
errors stop publication. No selection is explicitly labeled as untested.

Selection and review are separate CLI calls when candidates exist. The final
review receives the diff, counts, paths and up to five failed test names.
The GitHub comment includes measured counts and selected paths. A failing
test can still produce a completed review. This is not a full CI run.

Log in to the chosen CLI as the operating system user running Tacit. In a fresh
PowerShell window, run `(Get-Command agy.exe).Source` and set AGY_BIN to that
full path if the server cannot find agy. CLAUDE_BIN works similarly for Claude.

## Execution and trust

The runner selects the repository and project memory and handles approvals and
posting. The provider starts a fresh process in the prepared directory, sends
the prompt over stdin and translates streamed events. Antigravity uses
[structured input and output](https://antigravity.google/docs/cli/headless/)
in auto mode. A failed provider never retries with another service.

Only matched Jest commands and machine-readable reports consistent with the
verdict qualify for outcome approval. Antigravity 1.6.4 reports commands by
conversation and step. A changed output format or incomplete report can leave
a run without a proposal. A Jira comment is model output, not proof of execution.

Use trusted local repositories only. These processes run with the server user's
access. Claude retains its existing permission bypass. Neither a separate working
directory nor CLI auto mode is an OS sandbox. Do not enable this for untrusted
multi-tenant workloads without isolated workers and scoped credentials.
