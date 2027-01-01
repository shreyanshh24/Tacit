# Team access

## How people get in

1. Sign in with Google. The first time, write your name and pick what you do.
   Only a **Project Manager** can create projects. Otherwise the role is a label.
2. Create a project, or join one with a code such as `TACIT-7K4M-Q2WX`.
3. The project's owner finds the code in Settings. Asking to join sends the
   owner a request. Nothing is visible until they accept.
4. The owner can also invite a Google address. That person sees the invite when
   they sign in and needs no approval. Tacit does not send emails.

## Who sees what

| | Owner | Teammate |
| --- | --- | --- |
| Agents, decisions, activity | Yes | Yes |
| Someone else's chats | No | No |
| Needs Review | Shared decisions and your own answers | Same |
| The owner's other projects | Yes | No |
| Code, requests, invites, emails | Yes | No |
| GitHub, Jira, deleting an agent or the project | Yes | No |

Removing someone, or leaving, takes effect on the next request. What they
recorded stays, with their name. Joining again brings their own chats back.

An assumption warning on a shared decision can show the title of a plan that
came from a private chat.

## Updating an existing PostgreSQL database

Stop the app, then run `npm run pg:team` once. It saves a checked backup under
`.tacit-local/backups`, adds six tables and confirms every existing table is
unchanged before it commits. Running it again does nothing. `npm run dev` says
so if the update is missing. SQLite databases update by themselves.

## How it is stored

Each account keeps its own workspace. Joining a project adds a guest member row
in the owner's workspace (`guest_members`) and one `project_access` row for each
project. `lib/projectAccess.ts` holds the two rules every query uses: who can
open a project, and whose chat it is. The session resolves the acting member on
every request, so access is never cached. Demo mode has no team access.
