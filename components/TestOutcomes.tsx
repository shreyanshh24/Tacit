"use client";

import { useEffect, useState } from "react";

interface Outcome {
  run_id: number;
  ticket: string;
  branch: string;
  repo: string;
  command: string;
  commit_sha: string | null;
  recorded_at: string;
  verdict: "pass" | "fail";
  tests: { name: string; status: "passed" | "failed" }[];
  status: "pending" | "approved";
  reviewer: string | null;
  reviewed_by: number | null;
  reviewed_at: string | null;
}

const endpoint = "/api/test-outcomes";

async function fetchOutcomes(signal?: AbortSignal): Promise<Outcome[]> {
  const response = await fetch(endpoint, { signal, cache: "no-store" });
  if (!response.ok) throw new Error("Could not load test outcomes. Refresh to retry.");
  return (await response.json()).outcomes;
}

export default function TestOutcomes() {
  const [rows, setRows] = useState<Outcome[]>([]);
  const [approved, setApproved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    fetchOutcomes(controller.signal).then(setRows).catch(() => {
      if (!controller.signal.aborted) setError("Could not load test outcomes. Refresh to retry.");
    });
    return () => controller.abort();
  }, []);

  async function review(id: number, action: "approve" | "reject") {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const response = await fetch(endpoint, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, action }),
      });
      if (!response.ok) {
        if ([404, 409].includes(response.status)) setRows(await fetchOutcomes());
        throw new Error((await response.json()).error);
      }
      setNotice(action === "approve" ? `Run #${id} saved to project test history.`
        : `Run #${id} rejected. Shared memory is unchanged.`);
      setRows(await fetchOutcomes());
    } catch (e) {
      setError(e instanceof Error ? e.message : "Refresh to check the review status.");
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    if (rows.length && window.location.hash === "#test-outcomes") {
      document.getElementById("test-outcomes")?.scrollIntoView({ block: "start" });
    }
  }, [rows.length]);

  if (!rows.length && !error && !notice) return null;
  const pending = rows.filter(row => row.status === "pending").length;
  const visible = rows.filter(row => row.status === (approved ? "approved" : "pending"));
  return (
    <section id="test-outcomes" aria-label="Tester outcomes" className="mb-8 space-y-3 text-sm text-ink">
      <h2 className="text-lg font-semibold">Tester · Test outcomes</h2>
      <p className="text-muted">Approve an accurate report, even if tests failed. Agents will see it as history for this ticket.</p>
      <div className="flex gap-2">
        {[false, true].map(value => (
          <button key={String(value)} aria-pressed={approved === value} onClick={() => setApproved(value)}
            className="rounded-lg border border-line-strong px-3 py-2 aria-pressed:bg-accent aria-pressed:text-accent-ink">
            {value ? `Approved (${rows.length - pending})` : `Awaiting approval (${pending})`}
          </button>
        ))}
      </div>
      {notice && <p role="status">{notice}</p>}
      {error && <p role="alert" className="text-danger">{error}</p>}
      {!visible.length && !error && <p className="text-muted">{approved ? "No approved outcomes yet." : "No reports awaiting approval."}</p>}
      {visible.map(row => (
        <article key={row.run_id} className="space-y-3 rounded-xl border border-line-strong bg-surface p-5 wrap-anywhere">
          <h3 className="font-semibold">{row.ticket} · Run #{row.run_id} · <span className={row.verdict === "pass" ? "text-success" : "text-danger"}>{row.verdict}</span></h3>
          <p className="text-xs text-muted">{row.repo} · {row.branch}{row.commit_sha ? ` @ ${row.commit_sha.slice(0, 12)}` : " · commit not recorded"} · as of {row.recorded_at} UTC</p>
          <code className="text-xs">{row.command}</code>
          <ul className="max-h-64 overflow-auto">
            {row.tests.map((test, i) => (
              <li key={i} className="flex gap-3 border-b border-line py-2">
                <span className={test.status === "passed" ? "text-success" : "text-danger"}>{test.status}</span>
                {test.name}
              </li>
            ))}
          </ul>
          {row.status === "approved" ? (
            <p className="text-xs text-muted">Approved by {row.reviewer || `member #${row.reviewed_by}`} · {row.reviewed_at} UTC</p>
          ) : (
            <div className="flex gap-3">
              <button disabled={busy} onClick={() => review(row.run_id, "approve")}
                className="rounded-lg bg-accent px-4 py-2 font-medium text-accent-ink disabled:opacity-50">Approve report</button>
              <button disabled={busy} onClick={() => review(row.run_id, "reject")}
                className="rounded-lg border border-line-strong px-4 py-2 text-danger disabled:opacity-50">Reject</button>
            </div>
          )}
        </article>
      ))}
    </section>
  );
}
