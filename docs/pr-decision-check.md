# PR Quality decision check

PR Quality compares a pull request with the project's current decisions and
reports changes that go against one.

1. Ticket keys in the PR title or branch load the decisions linked to them.
2. The title and small windows of the changed lines are compared with every
   current decision using the local MiniLM model. Up to 4 more decisions
   scoring at least 0.25 are added. Replaced, flagged and foreign decisions are
   excluded.
3. A separate model call decides which of those apply and returns `conflicts`.
   Tacit also accepts the bare list, which Gemini often returns. It rejects the
   result if a conflict names a decision it was not given, and the run log says
   what was wrong without quoting the reply.

The run in Tacit explains each conflict and links to the decision. If the local model cannot load, only
decisions linked by ticket are checked and the run log says so.

## Where decision text goes

Matching runs locally. The matched decisions are then sent to the reviewer with
the diff: Google's Gemini API, or Antigravity when `AGENT_PROVIDER=antigravity`.

The model call that writes the GitHub review never receives decisions. When a
conflict is found the comment only says that one may exist and holds back the
other suggestions, which stay in Tacit. Readers can still
infer that a rule covers the changed code. To post the explanations as well,
tick "Explain decision conflicts on GitHub" when creating the agent. Agents
created earlier use the short comment.

PR Security writes a public comment too, so it receives no saved decisions or
approved test history.

Set `TACIT_PR_QUALITY_DECISIONS=off` and restart the worker to disable the check.

## Try it

`npx tsx scripts/demo-decision-check.ts` lists sample pull requests. Add a number
to review one with your configured model. It posts nothing.

`npx tsx scripts/eval-pr-decisions.ts` measures the matching step on 18 synthetic
cases, alone and buried in unrelated changes. It says nothing about how well the
reviewer judges a match, or about quality on a real repository.
