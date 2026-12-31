# PR Quality decision check

PR Quality compares a pull request with the project's current decisions and
reports changes that go against one.

1. Ticket keys in the PR title or branch load the decisions linked to them.
2. The title and small windows of the changed lines are compared with every
   current decision using the local MiniLM model. Up to 4 more decisions
   scoring at least 0.25 are added. Replaced, flagged and foreign decisions are
   excluded.
3. The reviewer decides which of those apply and returns `conflicts`. Tacit
   rejects the review if a conflict names a decision it was not given.

The GitHub comment describes each conflict in the reviewer's words. The run in
Tacit links to the decision itself. If the local model cannot load, only
decisions linked by ticket are checked and the run log says so.

## Where decision text goes

Matching runs locally. The matched decisions are then sent to the reviewer with
the diff: Google's Gemini API, or Antigravity when `AGENT_PROVIDER=antigravity`.
The reviewer is told to keep private wording out of the comment, but that is an
instruction, not a guarantee. Anyone who can read the PR can read the comment.

Set `TACIT_PR_QUALITY_DECISIONS=off` and restart the worker to disable the check.

## Try it

`npx tsx scripts/demo-decision-check.ts` lists sample pull requests. Add a number
to review one with your configured model. It posts nothing.

`npx tsx scripts/eval-pr-decisions.ts` measures the matching step on 18 synthetic
cases, alone and buried in unrelated changes. It says nothing about how well the
reviewer judges a match, or about quality on a real repository.
