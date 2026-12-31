import assert from "node:assert/strict";
import { after, mock, test } from "node:test";
import { openSqliteFixture } from "./sqliteFixture";

const { db, close } = openSqliteFixture();
after(close);

// getSession is swapped per-test: first a no-request-scope throw, then a valid
// session, so we can check both the quiet no-op and the real write.
let sessionImpl: () => Promise<{ teamId: number | null; memberId: number | null; projectId: number | null }> =
  async () => {
    throw new Error("`cookies` was called outside a request scope");
  };
mock.module("../lib/session", { namedExports: { getSession: () => sessionImpl() } });

test("logActivity is a silent no-op outside a request scope", async () => {
  const { logActivity } = await import("../lib/activity");
  const errors = mock.method(console, "error", () => {});
  const before = db.prepare("SELECT COUNT(*) FROM activities").pluck().get();

  const result = await logActivity({ type: "memory", title: "no scope" });

  assert.equal(result, null);
  assert.equal(errors.mock.calls.length, 0, "must not log an error when there is no request scope");
  assert.equal(db.prepare("SELECT COUNT(*) FROM activities").pluck().get(), before);
  errors.mock.restore();
});

test("logActivity still records an activity when a session resolves", async () => {
  const { logActivity } = await import("../lib/activity");
  sessionImpl = async () => ({ teamId: 1, memberId: 2, projectId: 100 });

  const id = await logActivity({ type: "capture", title: "captured", ref: "UPLOAD-9" });

  assert.equal(typeof id, "number");
  const row = db.prepare("SELECT type, title, project_id, member_id FROM activities WHERE id = ?").get(id);
  assert.deepEqual(row, { type: "capture", title: "captured", project_id: 100, member_id: 2 });
});
