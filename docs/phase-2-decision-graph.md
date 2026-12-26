# Phase 2 — finding related decisions

Status: Phase 2.5 adds assumption warnings to the one-hop Jira lookup.
Automatic conflict detection remains a proposal.

## Phase 2.4 connected decisions

Re-import Jira to populate the links. In Daily Scrum's project memory preview,
enter a ticket such as PAY-7. If PAY-7 relates to PAY-4, a decision saved for
PAY-4 can appear below direct matches with the path PAY-7 → PAY-4. A reference
in a comment, a similar description or a Blocks link does not qualify.

Only the Jira type named `Relates` is accepted, in either direction. Both tickets
must be in the same Jira project and import batch. The existing connector fetches
up to 50 tickets, so links outside that window and renamed/custom link types
can be absent. Refresh replaces links touching imported or confirmed-deleted
tickets. A Jira site or project-key change clears the project's stored pairs.
Re-import to see upstream changes. Queries use local SQLite only.

The preview, Daily Scrum, Ticket Tester and PR Security share the same lookup.
Direct matches win. If space remains, consider up to five distinct linked keys
in lexical order and add at most two unique eligible decisions, keeping eight
total. Follow decision versions as usual. Never traverse another Jira link.
Both ticket documents must still be active and in the authorized project.
The related JSON and guidance share a 2,048-byte UTF-8 budget. Existing prompt
instructions and direct context have separate costs. A large excerpt can be
skipped. The preview shows the chosen path if several lead to the same result.
Related history does not expand Jira update permissions, accepted requirements
or the exact-ticket lookup for approved test outcomes. PR Quality is unchanged.

Use `npm run eval:scrum-memory` for a controlled comparison. The last scenario
adds a synthetic PAY-7 to PAY-4 link to the existing fixture. It measures the
benefit of explicit evidence when available, not discovery of missing links.

## Phase 2.3 decision versions

In Decisions, choose **New version** on a current decision. Write a new
statement or select an independent saved decision in the same project.
Enter the reason and confirm the numbered replacement. Follow **Replaces**
and **Superseded by** to move through the chain. A correction is another
version. The original record, citations and source reviews stay intact.

Daily Scrum, Ticket Tester and PR Security follow explicit replacements
from exact Jira matches in their project. A newer date or a shared ticket
alone never retires a decision. For example, after A → B → C a search for
A's ticket returns C once, even if B also references that ticket. Other
decisions about the same ticket remain independent. A manual revision
inherits ticket scope without claiming the old document as its source.
The current version must pass the existing source and content checks.
When it fails them the chain supplies no guidance. Reviving a retired rule
implicitly could send agents stale policy.

The operation needs a signed-in project member. The API resolves identity
from the session. Version creation and linking use a single SQLite write
transaction. A stale edit, cycle, second parent or fork is rejected. This
is a human publishing action. Extraction and proposal approval do not infer
replacements. Chat history and PR Quality's diff-only context are unchanged.

## Phase 2.2 indexed comparison

Run `npm run bench:retrieval`. Each size and strategy gets a separate process
with the same deterministic data, schema and exact-ID checks from Phase 2.1.
The JSON query ignores the new table. Both paths still validate original
references, document ownership and source eligibility. Timings are milliseconds
on Windows x64, Node 22.14.0. Fresh connections can use the OS file cache.

| Links | Lookup | Key | Fresh median | Warm median | Warm p95 |
| ---: | --- | --- | ---: | ---: | ---: |
| 1,000 | json | PAY-4 | 2.186 | 0.99 | 1.708 |
| 1,000 | json | MISS-1 | 1.736 | 0.76 | 1.051 |
| 1,000 | indexed | PAY-4 | 1.521 | 0.443 | 1.175 |
| 1,000 | indexed | MISS-1 | 1.167 | 0.229 | 0.604 |
| 10,000 | json | PAY-4 | 7.873 | 6.991 | 8.609 |
| 10,000 | json | MISS-1 | 8.322 | 6.231 | 7.187 |
| 10,000 | indexed | PAY-4 | 1.519 | 0.26 | 0.385 |
| 10,000 | indexed | MISS-1 | 1.054 | 0.172 | 0.223 |
| 100,000 | json | PAY-4 | 75.197 | 77.95 | 88.309 |
| 100,000 | json | MISS-1 | 100.56 | 80.119 | 87.926 |
| 100,000 | indexed | PAY-4 | 1.525 | 0.336 | 0.509 |
| 100,000 | indexed | MISS-1 | 1.017 | 0.198 | 0.429 |

Across 672 lookups both strategies returned the expected IDs in order. The
eight hits added 1,806 bytes to the Scrum prompt and misses added zero.
At 100,000 links the warm hit median improved about 232 times. Database size
grew from 12.38 MiB in Phase 2.1 to 16.59 MiB. Sampled worker RSS peaks for
JSON and indexed reads respectively were 83.59/73.49, 76.73/77.40 and
106.63/94.39 MiB. Process memory varies between runs.

Index maintenance adds work on writes and a one-time backfill on upgrade.
The timings exclude those costs. This fixture grows unrelated rows and
keeps the matching set small. A ticket with many thousands of matching
decisions still requires sorting and eligibility checks. These numbers
do not predict total agent runtime or concurrent performance.

## Phase 2.1 local measurements

Run `npm run bench:retrieval` from the project root. It needs installed
dependencies, no sign-in, server or model. This run used Windows x64 and
Node 22.14.0 with the existing SQLite lookup on v2 at `8e0ca91`.

All timings below are milliseconds. Fresh is the median of five first queries
on new SQLite connections with the OS file cache left intact. Warm uses one
warm-up and 50 timed queries per case. The p95 is the 48th sorted observation.

| Links | Ticket | Fresh median | Warm median | Warm p95 | Returned | Extra prompt bytes |
| ---: | --- | ---: | ---: | ---: | ---: | ---: |
| 1,000 | PAY-4 | 1.556 | 0.858 | 1.517 | 8 | 1,806 |
| 1,000 | MISS-1 | 1.383 | 0.694 | 0.835 | 0 | 0 |
| 10,000 | PAY-4 | 7.733 | 6.465 | 7.497 | 8 | 1,806 |
| 10,000 | MISS-1 | 7.129 | 6.925 | 9.613 | 0 | 0 |
| 100,000 | PAY-4 | 84.725 | 74.915 | 88.028 | 8 | 1,806 |
| 100,000 | MISS-1 | 110.662 | 79.683 | 87.582 | 0 | 0 |

| Links | SQLite pages in MiB | Worker RSS before queries in MiB | Highest sampled RSS in MiB |
| ---: | ---: | ---: | ---: |
| 1,000 | 0.30 | 79.62 | 82.91 |
| 10,000 | 1.36 | 70.20 | 76.02 |
| 100,000 | 12.38 | 87.60 | 104.04 |

Each size runs in its own process and temporary database. One relationship
means one decision with one JSON Jira reference. Eight eligible rows stay
fixed. A second project shares the key and a newer decision references a
quarantined source. Other keys include PAY-40. Every one of 336 lookups
returned the expected IDs in order, with zero excluded results. This measures
exact-key correctness only. Semantic relevance is evaluated separately below.

Timing covers findScrumDecisionMemory including its source checks. Database
creation, connection opening, result validation and prompt rendering are outside
the timer. Extra bytes measure the UTF-8 difference between Daily Scrum prompts
with and without these fixed excerpts. Longer decisions can cost more. RSS
samples after lookups include Node, SQLite, setup and validation memory and can
miss brief peaks. No concurrency, embeddings, model calls or network are included.

Warm p95 stayed below the proposed 100 ms target on this run. Similar hit and
miss costs are consistent with expanding JSON references across many decisions.
Compare indexed lookup against these same cases before moving any production
traffic. Also test many links per decision, more source documents and competing
requests. SQLite runs synchronously here, so even 75 ms can delay other work.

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
500 characters each. The indexed path expands JSON only for candidate decisions.
Approved outcome retrieval returns up to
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

## Phase 2.5 — Rechecking assumptions

When Chat or the assumptions API analyzes a plan, snapshot current decision IDs
before model generation using the existing project memory lookup for each of
the first eight unique Jira keys in the plan. Each lookup retains its existing
eight-result limit (at most two related). No extra model call or agent prompt
content is required. A single-key plan supplies a fallback for untagged items.
For multi-key plans only explicit keys in both the assumption and plan count.

Save the project-owned plan, assumptions and dependency paths atomically.
Leave legacy plans without reliable project ownership unlinked. On Decisions
load, follow supersession from each captured version to its current successor.
Show one advisory per assumption on that card with a link to the original.
Removing a Jira edge suppresses that path on reload. Other paths survive.
This is a review cue based on shared ticket context, not proof of contradiction.
No validation state is changed. New decisions without a supersession link
and new Jira relationships do not retroactively create dependencies.
