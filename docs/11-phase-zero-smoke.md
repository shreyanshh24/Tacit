# Phase 0 browser smoke checks

Use an isolated SQLite database with synthetic data and a local Jira fixture.
Start Tacit on loopback. Use two projects to exercise project isolation.

1. Sync a document in the first project. Switch to the second project and check
   that search and the other project's saved record URLs do not expose it.
2. Open a flagged decision and saved answer from Needs Review. Mark one reviewed,
   check its reviewer and date in Reviewed, then undo the review and verify it
   goes back to Needs Review.
3. Save two answers citing different versions of the same path. Edit and remove
   the source through sync. Reopen both answers and check the inline citation and
   source button show the version saved with each answer.
4. Confirm a mock Jira deletion for a ticket cited only by a saved Chat answer.
   Confirm that fresh search omits it and that the saved citation displays the
   original text, **Jira ticket deleted**, and the UTC confirmation date. Return
   the ticket with different text, re-import it, and reopen the same citation.
   Check that the deleted label clears and that the original text still opens.
5. Stop the fixture server and verify that its loopback port has no listener.
