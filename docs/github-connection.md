# Connect GitHub to a private Tacit project

Google authenticates the person using Tacit. A GitHub App grants that person
access to selected repositories. You can use different emails for the two services.

## One-time local setup

1. Install Git and GitHub CLI. In [GitHub developer settings](https://github.com/settings/apps/new)
   register a **GitHub App**. Choose a unique name, use your project's homepage,
   and set the **Callback URL** to `http://localhost:3000/api/github/callback`.
   Leave webhooks and installation-time authorization off. Keep expiring user tokens on.
2. Give **Contents** read access, **Metadata** read access and **Pull requests**
   read access. To publish PR comments, allow **Pull requests** read and write.
   Start with a test repository. Choose who can install the app based on whether
   other accounts need to install it. Avoid granting access to all repositories.
3. Generate a client secret. Copy the client ID (not App ID), client secret and
   the slug from the app's public URL into the root `.env.local`. Generate a
   separate random encryption key once with this command and keep it private.

   ```powershell
   node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
   ```

   ```dotenv
   TACIT_ORIGIN=http://localhost:3000
   GITHUB_CLIENT_ID=your_client_id
   GITHUB_CLIENT_SECRET=your_client_secret
   GITHUB_APP_SLUG=your-app-slug
   TACIT_GITHUB_KEY=replace_with_the_64_hex_characters
   ```

   Never paste the key or secret in chat, expose them as NEXT_PUBLIC variables
   or commit them. Losing the key requires reconnecting accounts. Use HTTPS
   outside localhost. Restart with `npm run dev -- --webpack --hostname 127.0.0.1 --port 3000`
   and open [Tacit](http://localhost:3000).
4. Open a project and go to **Settings → GitHub repository**. Use **Manage
   repository access** to install the app on selected repos. Return to Tacit,
   choose **Connect GitHub**, authorize, and select **Save repository**.
   Repeat selection in each project. Use **Refresh list** after installation changes.

## PR Quality

Grant Pull requests read and write for comments.
Choose **Agents → New agent → PR Quality**, pick the open PR and create the agent.
Open it and click **Run now** to publish one Markdown comment. Each manual run
may post another comment. With the default Claude configuration PR Quality
continues to use Gemini for diff-only review and requires GOOGLE_API_KEY.
With AGENT_PROVIDER=antigravity it uses the local CLI. See the
[commit trust and test settings](agent-providers.md#pr-quality) before running.
Only review diffs you can share with the chosen provider.

The runner checks the saved repository and PR, limits the diff to 100,000 bytes,
validates the generated fields and rechecks both commit IDs before posting.
The GitHub comment includes the reviewed head revision. The check and publication
are separate GitHub requests, so a change can still arrive between them.

## Boundaries and trade-offs

- The OAuth callback requires the original session, member, project, a single-use
  state and a browser-held PKCE verifier. Tacit uses the GitHub account ID from
  GitHub. One GitHub identity links to one Tacit member. Switching identities
  requires disconnecting first.
- The owner chooses one repository by numeric ID. The server checks the user's
  installation list and readable branches. A rename, replacement or removal
  requires a new selection. GitHub commands use the owner's grant, including
  scheduled work and PR comments. Pause agents before switching repositories.
  Changing repositories keeps prior memory and schedules. Use separate projects
  for unrelated codebases.
- SQLite stores encrypted access and refresh tokens. The server refreshes expiring
  tokens on demand. Sign-out preserves scheduled access. Disconnect removes local
  grants and all that member's repository selections. Revoke GitHub authorization
  in [GitHub settings](https://github.com/settings/apps/authorizations) to invalidate
  outstanding tokens. Existing imports, runs and in-flight requests may remain.
- Listing installations for every operation costs GitHub API calls. This favors
  quick revocation detection over caching. Token refresh coordination is local to
  one Node process. Before SaaS deployment, isolate runners and secrets from
  untrusted code, coordinate refresh across replicas and add rate limits. The local
  Claude runner still has broad machine access. Only use trusted repositories.
- Legacy demo projects still use [server configuration](05-integrations/github.md).

[GitHub user authorization](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-a-user-access-token-for-a-github-app)
and [installation access](https://docs.github.com/en/rest/apps/installations).
