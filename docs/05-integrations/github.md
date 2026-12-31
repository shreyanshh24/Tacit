# Legacy demo GitHub configuration

For Google accounts use [GitHub App setup](../github-connection.md).
The following instructions apply only to legacy local projects.

1. Sign in with the GitHub CLI on the machine running Tacit using `gh auth login`.
2. Open Settings and find the project number under GitHub repository.
3. Add one JSON map to the server's `.env.local`. Substitute real project IDs
   and repository names. Each repository belongs to just one project.

   ```dotenv
   TACIT_SOURCE_REPOSITORIES='{"100":"acme/atlas","101":"acme/beacon"}'
   ```

4. Check enabled agents before restarting. The PR watcher can publish
   comments on open PRs after startup. Historical runs without a recorded
   repository cannot reliably suppress duplicate reviews after migration.
5. Restart Tacit and use **Settings → GitHub repository → Check access**.
   Tacit checks the returned repository name and reads a branch listing.
   This does not test write access or guarantee the requested branch exists.

## Routing

The old global CRM360_REPO is ignored. No mapping means no GitHub reads or
agent runs. Local document sync still works for unmapped projects. A malformed
or duplicate mapping disables repository resolution until corrected.

The branch and PR endpoints resolve the session project. Manual and scheduled
agents use the project saved on the agent, ignoring repository overrides.
Scrum and Tester clone from that repository. Tester evidence records its name.
The PR watcher lists each distinct configured repository once per poll and
skips unavailable repositories. The runner uses the same assignment for PR
selection, diff, clone and comment. A PR missing from the open list stops the
review. Run history records github_repo and deduplicates by agent, repo and PR.

The assignment also selects docs/ on main for source sync. Changing a mapping
does not purge old project knowledge. Use separate projects for unrelated work.

## Limitations

The local GitHub CLI identity is shared. This routing does not isolate the
credentials available to agent subprocesses. Use trusted repositories only.
Project-specific GitHub App credentials, verified user membership, sandboxed
execution and approval before publishing are still needed for hosted teams.
