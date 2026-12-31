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
program. Anyone who signs in can create projects, which use the site's Gemini
key. Nobody can open a project they do not own until its owner lets them in, and
a project without its own Jira connection never uses the server's.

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
