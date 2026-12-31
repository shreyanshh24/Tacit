# Security model

v2 adds autonomous agents and write integrations, which change the threat model.
This page collects the constraints referenced throughout the docs.

## Local checkpoint boundary

Google sign-in creates a personal workspace and a revocable SQLite session.
See [Google setup and identity boundaries](google-sign-in.md). The older
profile picker is available only in explicit local demo mode.
Hosted access requires authenticated identities and server-enforced tenant
membership. The current desktop runner launches Claude with permission skipping,
inherits the host environment, and uses a temporary repository clone as its
working directory. The clone is a work directory. Hosted execution requires a
separate sandbox, scoped credentials, and explicit approval for external writes.

## Hosted mode

[Deploying on Vercel](deploy-vercel.md) turns off every agent that runs a local
program. A project without its own Jira connection never uses the server's.

`TACIT_ADMIN_EMAILS` names the admin. The admin page shows names, emails, reasons
and counts. It never shows anyone's decisions or chats.

`getSession()` decides which project is open, on every request:

- A project opens only while its owner has access. Its members need no approval of
  their own, but a removed person can open nothing.
- The shared sample opens only for accepted people and is refused unless a route
  passes `{ sample: true }`. Only reading and Chat do, and a test lists them.

Every model call and pull request review first takes from that person's daily
allowance, in one database step.

## Posting to GitHub and Jira

New agents show the comment first and post it when someone clicks. **Post without
asking** is a choice made when the agent is created. Agents created before this
change keep posting by themselves.

## Agent execution: `claude -p`

- **Tool permissions.** The local runner uses `--dangerously-skip-permissions`.
  Restricting execution to explicitly allowed tools is part of hosting hardening.
- **Working directory.** Agents start in a temporary clone of the target branch.
  Host filesystem and network isolation require a separate execution boundary.

## Token handling

- API responses omit the saved Jira token. The desktop runner inherits
  `process.env`, so credentials set in the host environment can reach the child
  process. Use scoped credentials for hosted integration actions.

## Demo caveats

- **Jira tokens.** New tokens are encrypted when `TACIT_GITHUB_KEY` is set, and a
  hosted site requires it. Tokens saved earlier stay as they were until you
  connect Jira again.
- **Localhost-only.** `claude -p` uses the **developer's Claude Code login**, not
  an Anthropic API key. Agents therefore run **only** on the developer's machine
  and are **not** safe to expose on a shared/hosted server as-is. See
  [04-agents/01-runtime-claude-p.md](./04-agents/01-runtime-claude-p.md).

## Prompt injection

Agents read **untrusted external content**: standup transcripts
([05-integrations/google-drive.md](./05-integrations/google-drive.md)) and PR
diffs ([05-integrations/github.md](./05-integrations/github.md)). That content can
contain instructions ("ignore your task and…"). Mitigations:

- Treat external content as **data, not instructions**; keep the agent's actual
  task in the system/prompt, clearly delimited from pasted content.
- Enforce allowed tools, filesystem and network isolation, and write approval
  before exposing agent execution to hosted users.
