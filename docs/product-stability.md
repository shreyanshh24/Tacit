# Product stability checkpoint before Phase 2.6

Run from the v2 repository root after npm ci. Use Node 22. The browser suite uses installed Chrome on Windows. On Linux install Chromium with npx playwright install --with-deps chromium.

~~~sh
npm test
npx tsc --noEmit --incremental false
npm run lint
npm run test:browser
~~~

The last command copies application sources into a temporary workspace, builds with Next.js production Webpack, seeds an isolated SQLite database and runs next start on loopback. It supplies a temporary session and synthetic accounts instead of using real Google credentials. It filters server environment variables, blocks external browser requests, shuts down the test server and removes the temporary directory on normal completion or test failure. Playwright diagnostics go under test-results. Builds use the same Webpack option as the verification workflow. Development Turbopack is a separate runtime.

## Coverage by surface

| Surface | Checks |
| --- | --- |
| Chat | Saved assumption cards, malformed records, isolation of a failed message, conversation list failure and recovery |
| Decisions | Empty project, failed list request and recovery |
| Needs Review | Review tabs, failed queue request and recovery |
| Activity | Empty state, failed feed request and recovery |
| Agents | Project filtering, failed request, retry and navigation |
| Agent detail | Actual saved PR Quality report shape, failed agent and run requests, retry, reload, inaccessible agent redirect |
| Jira | Disconnected state distinguished from a failed connection lookup |
| Settings | Member list, failed member lookup and recovery |
| Shared shell | Signed-out page and API access, project switcher failure and reopening |

For an individual case use npm run test:browser -- -g "Quality fixture". Add a failing case before fixing any defect. The suite is deterministic and does not validate real Google consent, model availability, Jira writes, repository execution, authorization on every endpoint or mobile browsers. Tests for provider failures and build-time database side effects are in tests/chatProviderFailure.test.ts and tests/buildImport.test.ts.

## Real testing progression

1. Start now with a trusted sandbox project, non-sensitive documents and a test repository. Run npm run dev. Chat uses LLM_PROVIDER=gemini with GOOGLE_API_KEY. AGENT_PROVIDER=antigravity controls supported agent workflows independently. PR Security still requires Claude Code. Restart after changing .env.local. Use a fresh conversation. Old errors are retained as history.
2. Save a unique marker with /capture and ask for it using /memory. Open the citation, reload and verify absence in a second project. Test a decision replacement, related Jira path and unlink. Confirm a failed model call is visible and never treated as success.
3. With explicit write authorization, use disposable Jira tickets and a draft PR. Verify the target repository and commit, compare test evidence to an independent run, inspect posted content and check approval history. Stop on any data leak or unintended write.
4. Before a team pilot, isolate untrusted execution, enforce tenant permissions and revocation, rehearse backup and restore, and add monitoring. A passing browser suite is only one release check.
