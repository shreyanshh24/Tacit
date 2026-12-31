# Google sign-in on localhost

1. Open [Google Auth Platform](https://console.cloud.google.com/auth/overview).
   Create or select a Cloud project. Use **Get started** if prompted. Enter
   Tacit, a support email, and a contact email. Choose External for a personal
   Gmail account. Keep the app in Testing and add yourself under Audience if needed.
2. In [Clients](https://console.cloud.google.com/auth/clients), choose **Create client**
   and **Web application**. Name it Tacit Local. Add two Authorized JavaScript
   origins, `http://localhost` and `http://localhost:3000`. Use the actual port
   if different. The popup callback uses no redirect URI.
3. Add the public ID to the repository root's `.env.local` without overwriting
   other settings. Never put the OAuth client secret or downloaded JSON here.

   ```dotenv
   GOOGLE_CLIENT_ID=YOUR_WEB_CLIENT_ID.apps.googleusercontent.com
   ```

4. Restart with `npm run dev`. Open [Tacit](http://localhost:3000) using the
   registered hostname. Select Continue with Google. Create a private project.
   Sign out, sign in again and check the same project appears. A second Google
   account should start with a different empty workspace and can join yours
   with a project code.

See [Google's setup instructions](https://developers.google.com/identity/gsi/web/guides/get-google-api-clientid)
and [server verification guide](https://developers.google.com/identity/gsi/web/guides/verify-google-id-token).

## Design and trade-offs

Google Identity Services returns a signed ID token to the browser callback.
The server verifies it with google-auth-library for the configured client,
checks verified email and matches a browser-bound, single-use five-minute
nonce. Retry refreshes the challenge. Opening another sign-in tab invalidates
the previous challenge. Tacit never stores the Google credential or password.

The stable Google subject maps to one internal member. The first login creates
a new personal team. A matching name or email cannot claim a demo account.
There is no legacy account transfer. Verified sessions can select their own
projects and the ones they joined. See [Team access](./team-access.md).
Deleting a personal team removes its account mapping and sessions via cascade.

The browser gets an opaque HttpOnly, SameSite=Lax cookie (Secure in production).
SQLite stores its hash, member, selected project and seven-day expiry. Logging
out revokes the session. Use HTTPS in production. The project selection is
shared between tabs in the same browser profile.

Missing configuration locks sign-in. For a local demo without Google, set
`TACIT_DEMO_MODE=true`, omit GOOGLE_CLIENT_ID and run in development with
a database containing no verified accounts. This mode trusts browser-selected
identities. Never expose it to other users. The old global ingestion and
transcript endpoints are demo-only.

Keep the server local. Google identity alone does not isolate the server's
GitHub/Jira credentials, filesystem or agent subprocesses. Hosted access needs
separate permission checks, execution isolation and abuse controls.
