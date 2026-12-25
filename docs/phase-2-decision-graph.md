# Phase 2 proposal — finding related decisions

Status: design only. No schema, retrieval, prompt or publishing changes.

## What a link means

A graph stores records and the relationships between them. Keep the original
decision, ticket and evidence where they are. A link records which two records
are connected, how, when and why. A shared ticket alone cannot prove a conflict.

For example, imagine a decision that grants free shipping at ₹500 and a test
showing that exactly ₹500 incurs a fee. A reviewer could follow a ticket to
both records and flag the mismatch for a person to investigate. The saved
decision and the failing assertion need separate citations. This is an
illustration. The real PR used a threshold of 50 and all four tests passed.

## Starting baseline

Daily Scrum, Ticket Tester and PR Security use exact Jira keys. The current
lookup returns at most eight eligible decisions, with decision text capped at
500 characters each. It expands JSON references, so limiting returned rows
does not bound the work SQLite does. Approved outcome retrieval returns up to
three summaries. PR Quality currently receives no shared decision context.

The small offline fixture in `npm run eval:scrum-memory` has six relevant
matches across its queries. These are development results, not production estimates.

| Method | Relevant returned | Unrelated returned | Missed |
| --- | ---: | ---: | ---: |
| Exact Jira keys | 5 | 0 | 1 |
| MiniLM cosine ≥ 0.4 | 5 | 1 | 1 |
| Either | 6 | 1 | 0 |

First question: can an explicit, sourced link recover the related-ticket miss
without introducing the unrelated retry policy? Never manufacture a link to
improve the score. If evidence is absent, leave that case unresolved.

## Proposed first increment

1. Benchmark today's lookup on fixed fixtures before changing it. Add tests for
   repeated Jira keys across projects, missing links, stale sources, rejected
   evidence and superseded decisions.
2. Build a read-only preview for one authorized project and one ticket.
   Reuse SQLite. Index links by project, ticket and decision. Derive links
   from existing source references and keep source version IDs. Backfill
   idempotently and update only affected links when source records change.
   Preserve the original history. A separate graph service adds operational
   work before we know whether deeper traversals help.
3. Start with direct links. Allow one additional explicit related-ticket link
   only in the evaluation. Bound candidate counts before ranking. Recheck
   project access, approval and source eligibility on every hop. Keep old
   versions available for history and exclude superseded advice by default.
4. Show why each match appeared, with links to its original evidence. Keep the
   preview internal. Never send private project excerpts to GitHub automatically.
   No extra model call is needed to follow indexed links.
5. Compare against exact lookup before changing agent prompts. Defer inferred
   links, automatic conflict detection and dedicated graph infrastructure.

## Performance checks before rollout

- Measure lookup time separately from checkout, dependency installation, model
  selection, tests, final review and GitHub publication. Record durations,
  counts and prompt sizes without storing private prompt bodies.
- Compare cold and warm lookups with 1,000, 10,000 and 100,000 links. Report
  median and p95 latency, relevant matches, false matches and cross-project leaks.
- Proposed targets: under 100 ms for 95% of warm local lookups, no cross-project
  or ineligible results, at most three decision excerpts and 1,500 additional
  tokens total including citations. These targets are unmeasured. Return fewer
  excerpts when necessary. Keep full sources available on demand.
- Prefer indexed reads before adding a cache. If caching becomes necessary,
  scope entries to project, access rights and memory revision. Invalidate on
  permission, approval, source and decision changes.
- Keep long-running tests in the agent job while Chat remains usable. If a
  lookup is unavailable, show that context was unavailable and avoid claiming
  agreement or conflict.
