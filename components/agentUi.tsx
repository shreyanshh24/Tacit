"use client";

import { displayReader } from "@/lib/displayReader";
import { useEffect, useRef } from "react";

export type AgentType = "scrum" | "tester" | "pr_security" | "pr_quality";

export const TYPE_LABEL: Record<AgentType, string> = {
  scrum: "Daily Scrum",
  tester: "Ticket Tester",
  pr_security: "PR Security Review",
  pr_quality: "PR Quality",
};

export const TYPE_DESC: Record<AgentType, string> = {
  pr_quality: "Review a PR and post feedback on GitHub. With Antigravity, Tacit can run selected tests locally on a trusted commit.",
  scrum:
    "Reads a standup transcript, posts a progress update to every Jira ticket mentioned, and proposes decisions for human approval.",
  tester:
    "Clones a branch, generates and runs the ticket's tests, and posts a pass/fail verdict to Jira.",
  pr_security:
    "Watches a branch — when a PR targets it, reviews the diff for vulnerabilities and posts a security report on the PR.",
};

type LocalTestReport = {
  runner: string;
  files: string[];
  passed: number;
  failed: number;
  failures: string[];
};

export interface RunResult {
  verdict?: string;
  severity?: string;
  summary?: string;
  tests?: string | LocalTestReport | null;
  comment?: string;
  error?: string;
  raw?: string;
  findings?: {
    title?: string;
    severity?: string;
    location?: string;
    detail?: string;
  }[];
  updates?: { ticketKey?: string; summary?: string; comment?: string }[];
  decisionsRecorded?: number;
  decisionsProposed?: number;
  testOutcomeProposed?: boolean;
  decisionsChecked?: number;
  heldSuggestions?: string[];
  conflicts?: { decisionId?: number; title?: string; explanation?: string }[];
}

export function readRunResult(value: unknown) {
  const read = displayReader();
  const r = read.record(value) ?? {};
  const result = {
    summary: read.text(r.summary),
    comment: read.text(r.comment),
    verdict: read.text(r.verdict),
    severity: read.text(r.severity),
    error: read.text(r.error),
    decisionsRecorded: read.count(r.decisionsRecorded),
    decisionsProposed: read.count(r.decisionsProposed),
    testOutcomeProposed: r.testOutcomeProposed === true,
    tests: r.tests,
    decisionsChecked: read.count(r.decisionsChecked),
    heldSuggestions: read.strings(r.heldSuggestions),
    conflicts: r.conflicts == null ? undefined : read.rows(r.conflicts).map(c => ({
      decisionId: read.count(c.decisionId), title: read.text(c.title), explanation: read.text(c.explanation),
    })),
    findings: r.findings == null ? undefined : read.rows(r.findings).map(f => ({
      title: read.text(f.title), severity: read.text(f.severity),
      location: read.text(f.location), detail: read.text(f.detail),
    })),
    updates: r.updates == null ? undefined : read.rows(r.updates).map(u => ({
      ticketKey: read.text(u.ticketKey), summary: read.text(u.summary), comment: read.text(u.comment),
    })),
  };
  return { ...result, incomplete: read.incomplete };
}

export type Tone = "green" | "red" | "amber" | "blue" | "gray";

export function Badge({
  tone,
  children,
}: {
  tone: Tone;
  children: React.ReactNode;
}) {
  const map: Record<Tone, string> = {
    green: "bg-success/12 text-success",
    red: "bg-danger/12 text-danger",
    amber: "bg-warning/12 text-warning",
    blue: "bg-info/12 text-info",
    gray: "bg-surface text-ink",
  };
  return (
    <span className={`rounded px-1.5 py-0.5 text-[10px] ${map[tone]}`}>
      {children}
    </span>
  );
}

export function StatusBadge({ status }: { status: string }) {
  const tone: Tone =
    status === "done"
      ? "green"
      : status === "failed"
        ? "red"
        : status === "running"
          ? "amber"
          : "gray";
  return <Badge tone={tone}>{status}</Badge>;
}

export function sevTone(sev: string): Tone {
  if (sev === "critical" || sev === "high") return "red";
  if (sev === "medium") return "amber";
  if (sev === "low") return "blue";
  return "gray";
}

export interface TestCase {
  name: string;
  status: "pending" | "running" | "pass" | "fail";
  detail?: string;
}

/** Extract the current step (last "■ …" phase marker) from a run log. */
export function currentPhase(log: string): string {
  const phases = log
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.startsWith("■"))
    .map((l) => l.replace(/^■\s*/, ""));
  return phases[phases.length - 1] || "";
}

/** Non-technical live view: each test is a card that fills in pass/fail. */
export function TestGrid({
  tests: rawTests,
  running,
}: {
  tests: TestCase[];
  running: boolean;
}) {
  const read = displayReader();
  const tests: TestCase[] = [];
  for (const row of read.rows(rawTests)) {
    const { name, status } = row;
    if (typeof name !== "string" ||
      (status !== "pass" && status !== "fail" && status !== "pending" && status !== "running")) {
      read.invalid();
      continue;
    }
    tests.push({ name, status, detail: read.text(row.detail) });
  }
  const warning = read.incomplete && <p className="text-xs text-warning">Some test details are unavailable.</p>;
  if (!tests.length && warning) return warning;
  const passed = tests.filter((t) => t.status === "pass").length;
  const failed = tests.filter((t) => t.status === "fail").length;
  const pending = tests.filter(
    (t) => t.status === "pending" || t.status === "running"
  ).length;

  if (tests.length === 0) {
    return (
      <div className="rounded-lg border border-line bg-inset p-6 text-center text-[13px] text-ink">
        {running ? (
          <span className="animate-pulse">
            The agent is reading the ticket and figuring out what to test…
          </span>
        ) : (
          "No tests yet."
        )}
      </div>
    );
  }

  return (
    <div>
      {warning}
      <div className="mb-3 flex flex-wrap items-center gap-2 text-[12px]">
        <span className="rounded-full bg-success/12 px-2.5 py-1 font-medium text-success">
          ✓ {passed} passed
        </span>
        <span className="rounded-full bg-danger/12 px-2.5 py-1 font-medium text-danger">
          ✗ {failed} failed
        </span>
        {pending > 0 && (
          <span className="rounded-full bg-surface px-2.5 py-1 text-ink">
            {pending} {running ? "running…" : "pending"}
          </span>
        )}
      </div>

      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        {tests.map((t, i) => (
          <TestCard key={i} test={t} />
        ))}
      </div>
    </div>
  );
}

function TestCard({ test }: { test: TestCase }) {
  const style: Record<
    TestCase["status"],
    { box: string; icon: string; label: string }
  > = {
    pass: {
      box: "border-success/35 bg-success/12",
      icon: "✓",
      label: "text-success",
    },
    fail: {
      box: "border-danger/35 bg-danger/12",
      icon: "✗",
      label: "text-danger",
    },
    running: {
      box: "border-accent-line bg-accent-soft animate-pulse",
      icon: "⋯",
      label: "text-accent",
    },
    pending: {
      box: "border-line bg-surface",
      icon: "○",
      label: "text-muted",
    },
  };
  const s = style[test.status];
  return (
    <div className={`flex gap-2.5 rounded-lg border p-3 ${s.box}`}>
      <span className={`mt-0.5 text-[15px] leading-none ${s.label}`}>{s.icon}</span>
      <div className="min-w-0">
        <p className="text-[13px] font-medium text-foreground">{test.name}</p>
        {test.detail && (
          <p className="mt-0.5 text-[12px] leading-snug text-ink">
            {test.detail}
          </p>
        )}
      </div>
    </div>
  );
}

export interface StepCard {
  id: string;
  label: string;
  status: "running" | "done" | "fail" | "skipped" | "info";
  detail?: string;
  tone?: "green" | "red" | "amber" | "blue" | "gray";
}

/** Non-technical live view for Scrum / PR-Security: outcome cards. */
export function StepGrid({
  steps,
  running,
  emptyLabel,
}: {
  steps: StepCard[];
  running: boolean;
  emptyLabel?: string;
}) {
  if (steps.length === 0) {
    return (
      <div className="rounded-lg border border-line bg-inset p-6 text-center text-[13px] text-ink">
        {running ? (
          <span className="animate-pulse">{emptyLabel ?? "Working…"}</span>
        ) : (
          "Nothing yet."
        )}
      </div>
    );
  }
  return (
    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
      {steps.map((s) => (
        <StepCardView key={s.id} step={s} />
      ))}
    </div>
  );
}

function StepCardView({ step }: { step: StepCard }) {
  const toneBox: Record<string, string> = {
    green: "border-success/35 bg-success/12",
    red: "border-danger/35 bg-danger/12",
    amber: "border-warning/35 bg-warning/12",
    blue: "border-info/35 bg-info/12",
    gray: "border-line bg-surface",
  };
  const icon: Record<StepCard["status"], string> = {
    running: "⋯",
    done: "✓",
    fail: "✗",
    skipped: "—",
    info: "•",
  };
  const box =
    step.status === "running"
      ? "border-accent-line bg-accent-soft animate-pulse"
      : toneBox[step.tone ?? "gray"] ?? toneBox.gray;
  return (
    <div className={`flex gap-2.5 rounded-lg border p-3 ${box}`}>
      <span className="mt-0.5 text-[15px] leading-none text-foreground">
        {icon[step.status]}
      </span>
      <div className="min-w-0">
        <p className="text-[13px] font-medium text-foreground">{step.label}</p>
        {step.detail && (
          <p className="mt-0.5 text-[12px] leading-snug text-ink">{step.detail}</p>
        )}
      </div>
    </div>
  );
}

/** A live, auto-scrolling terminal that renders the agent run log with light styling. */
export function LogTerminal({ log, live }: { log: string; live?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (live && ref.current) ref.current.scrollTop = ref.current.scrollHeight;
  }, [log, live]);

  const lines = log.split("\n");
  return (
    <div
      ref={ref}
      className="max-h-[28rem] overflow-auto rounded-lg border border-line bg-inset p-3 font-mono text-[11.5px] leading-relaxed"
    >
      {log.trim() === "" ? (
        <span className="text-muted">Waiting for the agent to start…</span>
      ) : (
        lines.map((l, i) => <LogLine key={i} line={l} />)
      )}
    </div>
  );
}

function LogLine({ line }: { line: string }) {
  const t = line.trimStart();
  if (t.startsWith("■"))
    return (
      <div className="mt-2 font-semibold text-accent">
        {line.replace(/^\s*■\s*/, "▸ ")}
      </div>
    );
  if (t.startsWith("▸")) return <div className="text-info">{line}</div>;
  if (t.startsWith("⚙"))
    return <div className="text-success whitespace-pre-wrap">{line}</div>;
  if (t.startsWith("→"))
    return <div className="text-muted whitespace-pre-wrap">{line}</div>;
  if (t.startsWith("✖"))
    return <div className="text-danger whitespace-pre-wrap">{line}</div>;
  return <div className="text-ink whitespace-pre-wrap">{line || " "}</div>;
}

/** Render the structured result of a finished run (all three agent types). */
function TestEvidence({ tests }: { tests: unknown }) {
  if (!tests) return null;
  if (typeof tests === "string") return <p className="text-[12px] text-ink">{tests}</p>;

  // Saved run JSON can predate the current report format.
  const read = displayReader();
  const report = read.record(tests);
  const runner = read.text(report?.runner);
  const files = read.strings(report?.files);
  const failures = read.strings(report?.failures);
  const passed = read.count(report?.passed);
  const failed = read.count(report?.failed);
  if (!runner || !files || !failures || passed == null || failed == null) {
    return <p className="text-xs text-muted">Test details unavailable for this run.</p>;
  }

  return (
    <section className="space-y-2 break-words text-xs text-ink">
      <p className="font-medium">Local tests · {runner} · {passed} passed, {failed} failed</p>
      <ul className="font-mono">
        {files.map((file, i) => <li key={i}>{file}</li>)}
      </ul>
      {failures.length > 0 && (
        <ul aria-label="Failed tests" className="list-inside list-disc text-danger">
          {failures.map((name, i) => <li key={i}>{name}</li>)}
        </ul>
      )}
    </section>
  );
}

export function ResultView({
  res: raw,
  jira_ref,
  pr_ref,
}: {
  res: RunResult | null;
  jira_ref?: string | null;
  pr_ref?: string | null;
}) {
  if (!raw) return null;
  const res = readRunResult(raw);
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        {res.verdict && (
          <Badge tone={res.verdict === "pass" ? "green" : res.verdict === "fail" ? "red" : "gray"}>
            {res.verdict}
          </Badge>
        )}
        {res.severity && (
          <Badge tone={sevTone(res.severity)}>severity: {res.severity}</Badge>
        )}
        {jira_ref && (
          <span className="text-[11px] text-info">→ posted to {jira_ref}</span>
        )}
        {pr_ref && (
          <span className="text-[11px] text-info">
            → commented on PR #{pr_ref}
          </span>
        )}
      </div>

      {res.incomplete && <p className="text-xs text-warning">Some result details are unavailable.</p>}
      {res.summary && <p className="text-[13px] text-foreground">{res.summary}</p>}
      {res.conflicts && res.conflicts.length > 0 ? (
        <section aria-label="Conflicts with project decisions" className="space-y-1.5 text-[12px] text-ink">
          <h3 className="font-semibold text-danger">Conflicts with project decisions</h3>
          <ul className="space-y-1.5">
            {res.conflicts.map((c, i) => (
              <li key={i}>
                <a className="text-accent underline" href={`/decisions?decision=${c.decisionId}`}>{c.title}</a>
                {c.explanation ? <> — {c.explanation}</> : null}
              </li>
            ))}
          </ul>
          {res.heldSuggestions && res.heldSuggestions.length > 0 && (
            <details>
              <summary className="cursor-pointer text-muted hover:text-ink">Other suggestions, not posted</summary>
              <ul className="mt-1 list-inside list-disc space-y-1">
                {res.heldSuggestions.map((s, i) => <li key={i}>{s}</li>)}
              </ul>
            </details>
          )}
        </section>
      ) : res.decisionsChecked ? (
        <p className="text-[12px] text-muted">
          No conflicts found with {res.decisionsChecked} related decision{res.decisionsChecked === 1 ? "" : "s"}.
        </p>
      ) : null}
      <TestEvidence tests={res.tests} />
      {res.error && <p className="text-[12px] text-danger">⚠ {res.error}</p>}

      {res.findings && res.findings.length > 0 && (
        <ul className="space-y-1.5">
          {res.findings.map((f, i) => (
            <li key={i} className="text-[12px] text-ink">
              <span className="text-danger">●</span> <b>{f.title}</b>
              {f.severity ? <> <Badge tone={sevTone(f.severity)}>{f.severity}</Badge></> : null}
              {f.location ? (
                <span className="text-muted"> ({f.location})</span>
              ) : null}
              {f.detail ? <> — {f.detail}</> : null}
            </li>
          ))}
        </ul>
      )}

      {res.testOutcomeProposed ? (
        <a className="text-xs text-accent underline" href="/decisions#test-outcomes">
          Test report submitted · View test outcomes
        </a>
      ) : null}
      {res.decisionsProposed ? (
        <a className="text-xs text-accent underline" href="/decisions">
          Proposed {res.decisionsProposed} for review in Decisions
        </a>
      ) : null}
      {res.decisionsRecorded ? (
        <p className="text-[12px] text-info">
          🗂 Recorded {res.decisionsRecorded} decision
          {res.decisionsRecorded === 1 ? "" : "s"} to the project&apos;s Decisions log.
        </p>
      ) : null}

      {res.updates && res.updates.length > 0 && (
        <div className="space-y-2">
          {res.updates.map((u, i) => (
            <div
              key={i}
              className="rounded-lg border border-line bg-surface p-3"
            >
              <div className="flex items-center gap-2">
                <Badge tone="blue">{u.ticketKey}</Badge>
                {u.summary && (
                  <span className="text-[12px] text-ink">{u.summary}</span>
                )}
              </div>
              {u.comment && (
                <pre className="mt-2 whitespace-pre-wrap text-[12px] leading-relaxed text-ink">
                  {u.comment}
                </pre>
              )}
            </div>
          ))}
        </div>
      )}

      {res.comment && !res.updates && (
        <details className="text-[12px]">
          <summary className="cursor-pointer text-muted hover:text-ink">
            Posted comment
          </summary>
          <pre className="mt-2 whitespace-pre-wrap rounded-lg bg-inset p-3 leading-relaxed text-ink">
            {res.comment}
          </pre>
        </details>
      )}
    </div>
  );
}
