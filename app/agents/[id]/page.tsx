"use client";

import RecordBoundary from "@/components/RecordBoundary";

import { useCallback, useEffect, useRef, useState } from "react";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import AgentMemoryPreview from "@/components/AgentMemoryPreview";
import {
  AgentType,
  TYPE_LABEL,
  TYPE_DESC,
  StatusBadge,
  LogTerminal,
  ResultView,
  RunResult,
  TestGrid,
  TestCase,
  StepGrid,
  StepCard,
  currentPhase,
} from "@/components/agentUi";

interface RunSummary {
  id: number;
  status: string;
  trigger?: string | null;
  started_at?: string | null;
  finished_at?: string | null;
  result: RunResult | null;
  jira_ref?: string | null;
  pr_ref?: string | null;
}
interface RunFull extends RunSummary {
  log: string;
  tests?: TestCase[];
  steps?: StepCard[];
}
interface AgentDetail {
  id: number;
  type: AgentType;
  name: string;
  config: Record<string, unknown>;
  enabled: boolean;
  schedule_cron: string | null;
  provider?: string;
}

export default function AgentDetailPage() {
  const params = useParams();
  const router = useRouter();
  const search = useSearchParams();
  const id = Number(params.id);

  const [agent, setAgent] = useState<AgentDetail | null>(null);
  const [runs, setRuns] = useState<RunSummary[]>([]);
  const [activeRunId, setActiveRunId] = useState<number | null>(null);
  const [run, setRun] = useState<RunFull | null>(null);
  const [starting, setStarting] = useState(false);
  const [showLog, setShowLog] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [failedRun, setFailedRun] = useState<number | null>(null);
  const [retry, setRetry] = useState(0);
  const [loadFailed, setLoadFailed] = useState(false);
  const autoStarted = useRef(false);

  const loadAgent = useCallback(async () => {
    const response = await fetch(`/api/agents/${id}`).catch(() => null);
    if (response?.status === 404) {
      router.replace("/agents");
      return {};
    }
    const d = response?.ok ? await response.json().catch(() => null) : null;
    setLoadFailed(!d?.agent);
    if (!d?.agent) return {};
    setAgent(d.agent);
    if (d.runs) setRuns(d.runs);
    return d;
  }, [id, router]);

  async function deleteAgent() {
    if (!confirm("Delete this agent and all its runs? This cannot be undone.")) return;
    const response=await fetch(`/api/agents/${id}`, { method: "DELETE" });
    if(!response.ok){
      const data=await response.json().catch(()=>null);
      alert(data?.error ?? "Could not delete this agent.");
      return;
    }
    router.push("/agents");
  }

  const scan = useCallback(async () => {
    setScanning(true);
    try {
      const d = await fetch(`/api/agents/${id}/scan`, { method: "POST" }).then((r) =>
        r.json()
      );
      if (d.error) alert("Scan failed: " + d.error);
      else if (!d.queued) alert("No new transcripts found in the watched folder.");
      const latest = await loadAgent();
      // A repository check may finish before the first poll sees a running job.
      if (d.queued && latest.runs?.length) {
        setRun(null);
        setActiveRunId(latest.runs[0].id);
      }
    } finally {
      setScanning(false);
    }
  }, [id, loadAgent]);

  const start = useCallback(async () => {
    setStarting(true);
    try {
      const d = await fetch(`/api/agents/${id}/run`, { method: "POST" }).then((r) =>
        r.json()
      );
      if (d.runId) {
        setActiveRunId(d.runId);
        setRun(null);
      } else if (d.error) {
        alert("Run failed: " + d.error);
      }
    } finally {
      setStarting(false);
      await loadAgent();
    }
  }, [id, loadAgent]);

  // Initial load + optional auto-start (when arriving via "Run now").
  useEffect(() => {
    (async () => {
      const d = await loadAgent();
      if (!d.agent) return;
      if (search.get("run") === "1" && !autoStarted.current && d.agent?.type !== "scrum" && d.agent?.type !== "pr_quality") {
        autoStarted.current = true;
        router.replace(`/agents/${id}`);
        await start();
      } else {
        const list: RunSummary[] = d.runs || [];
        const running = list.find((r) => r.status === "running") ?? list.find(r=>r.status==="queued");
        const selected=Number(search.get("runId"));
        setActiveRunId(Number.isSafeInteger(selected)&&selected>0?selected:(running ?? list[0])?.id ?? null);
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Poll the active run's full log while it streams.
  useEffect(() => {
    if (activeRunId == null) return;
    let stop = false;
    let t: ReturnType<typeof setTimeout>;
    const loop = async () => {
      const d = await fetch(`/api/agents/${id}/runs/${activeRunId}`)
        .then((r) => r.json())
        .catch(() => null);
      if (stop) return;
      if (!d?.run) {
        setFailedRun(activeRunId);
        return;
      }
      setFailedRun(null);
      setRun(d.run);
      if (!["running","queued","cancelling"].includes(d.run.status)) {
        await loadAgent();
        return;
      }
      t = setTimeout(loop, 800);
    };
    loop();
    return () => {
      stop = true;
      clearTimeout(t);
    };
  }, [activeRunId, id, loadAgent, retry]);

  // Idle detection: pick up a watcher-triggered run while sitting on the page.
  useEffect(() => {
    const iv = setInterval(async () => {
      if (search.has("runId") || ["running","queued","cancelling"].includes(run?.status??"")) return;
      const d = await fetch(`/api/agents/${id}`)
        .then((r) => r.json())
        .catch(() => null);
      if (!d?.runs) return;
      setRuns(d.runs);
      const running = d.runs.find((r: RunSummary) => r.status === "running" || r.status==="queued");
      if (running && running.id !== activeRunId) setActiveRunId(running.id);
    }, 3000);
    return () => clearInterval(iv);
  }, [id, run?.status, activeRunId,search]);

  if (!agent && loadFailed) {
    return <p role="alert" className="p-6">Could not load agent. Return to Agents and reopen it to try again.</p>;
  }
  if (!agent) {
    return (
      <div className="mx-auto w-full max-w-3xl px-6 py-8 text-sm text-muted">
        Loading…
      </div>
    );
  }

  const isRunning = ["running","queued","cancelling"].includes(run?.status??"") || starting;
  const configStr = Object.entries(agent.config)
    .map(([k, v]) => `${k}: ${v}`)
    .join(" · ");

  return (
    <div className="mx-auto w-full max-w-3xl px-6 py-8">
      <Link href="/agents" className="text-[12px] text-muted hover:text-ink">
        ← Agents
      </Link>

      <div className="mt-3 flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span className="rounded-md bg-accent-soft px-2 py-0.5 text-[11px] font-medium text-accent">
              {TYPE_LABEL[agent.type]}
            </span>
            <h1 className="text-lg font-semibold text-foreground">{agent.name}</h1>
          </div>
          <p className="mt-1 text-[12px] text-muted">{configStr || TYPE_DESC[agent.type]}</p>
          {agent.provider && (
            <p className="mt-1 text-[12px] text-muted">Provider: <b>{agent.provider}</b></p>
          )}
          {agent.type === "pr_quality" && <p className="mt-1 text-xs text-muted">{TYPE_DESC.pr_quality}</p>}
          {agent.type === "pr_security" && (
            <p className="mt-1 text-[11px] text-info">
              👀 Watching branch{" "}
              <b>{String(agent.config.baseBranch || agent.config.branch || "main")}</b> — any new PR
              targeting it is reviewed automatically.
            </p>
          )}
          {agent.type === "scrum" && (
            <p className="mt-1 text-[11px] text-info">
              📁 Watching folder{" "}
              <b>{String(agent.config.folder || "data/crm360/01_Meeting_Transcripts")}</b> — each new
              transcript is processed in its own run.
            </p>
          )}
          {agent.schedule_cron && (
            <p className="mt-1 text-[11px] text-muted">⏱ schedule: {agent.schedule_cron}</p>
          )}
        </div>
        {agent.type === "scrum" ? (
          <button
            onClick={scan}
            disabled={scanning}
            className="shrink-0 rounded-lg bg-accent px-4 py-2 text-sm font-medium text-accent-ink disabled:opacity-50"
          >
            {scanning ? "Checking…" : "Check for new transcripts"}
          </button>
        ) : (
          <button
            onClick={start}
            disabled={isRunning}
            className="shrink-0 rounded-lg bg-accent px-4 py-2 text-sm font-medium text-accent-ink disabled:opacity-50"
          >
            {run?.status==="queued" ? "Queued…" : isRunning ? "Running…" : "Run now"}
          </button>
        )}
      </div>

      {agent.type === "scrum" && <AgentMemoryPreview key={agent.id} agentId={agent.id} />}

      {/* Live run panel */}
      <div className="mt-6">
        <div className="mb-2 flex items-center gap-2">
          <h2 className="text-sm font-medium text-foreground">
            {run ? (run.status === "running" ? "Live run" : `Run #${run.id}`) : "Run"}
          </h2>
          {run && <StatusBadge status={run.status} />}
          {run?.status === "running" && (
            <span className="animate-pulse text-[11px] text-warning">working…</span>
          )}
        </div>

        {failedRun !== null && failedRun === activeRunId && (
          <p role="alert" className="mb-3 text-sm text-warning">
            Could not refresh this run.{" "}
            <button className="underline" onClick={() => setRetry(n => n + 1)}>Retry loading run</button>
          </p>
        )}

        {/* Friendly "what's happening now" banner */}
        {run && run.status === "running" && currentPhase(run.log || "") && (
          <div className="mb-3 flex items-center gap-2 rounded-lg border border-accent-line bg-accent-soft px-3 py-2 text-[13px] text-accent">
            <span className="inline-block h-2 w-2 animate-pulse rounded-full bg-accent" />
            {currentPhase(run.log || "")}…
          </div>
        )}

        {agent.type === "tester" ? (
          run ? (
            <>
              <RecordBoundary key={run.id} label="test list">
                <TestGrid tests={run.tests || []} running={run.status === "running"} />
              </RecordBoundary>
              <LogToggle
                show={showLog}
                onToggle={() => setShowLog((s) => !s)}
                log={run.log || ""}
                live={run.status === "running"}
              />
            </>
          ) : (
            <Placeholder>
              {isRunning
                ? "Starting the agent…"
                : "Click Run now — you'll watch each test appear and turn green or red."}
            </Placeholder>
          )
        ) : agent.type === "scrum" || agent.type === "pr_security" ? (
          run ? (
            <>
              <StepGrid
                steps={run.steps || []}
                running={run.status === "running"}
                emptyLabel={
                  agent.type === "scrum"
                    ? "Reading the transcript and finding tickets…"
                    : "Reviewing the change for vulnerabilities…"
                }
              />
              <LogToggle
                show={showLog}
                onToggle={() => setShowLog((s) => !s)}
                log={run.log || ""}
                live={run.status === "running"}
              />
            </>
          ) : (
            <Placeholder>
              {isRunning
                ? "Starting…"
                : agent.type === "scrum"
                  ? "Click ‘Check for new transcripts’ to process new standups."
                  : "Waiting for a PR — reviews run automatically. Or Run now to review the latest."}
            </Placeholder>
          )
        ) : run ? (
          <LogTerminal log={run.log || ""} live={run.status === "running"} />
        ) : (
          <Placeholder>
            {isRunning ? "Starting the agent…" : "Click Run now to start a run and watch it live."}
          </Placeholder>
        )}

        {run?.result && (
          <div className="mt-4 rounded-xl border border-line bg-surface p-4">
            <h3 className="mb-2 text-[12px] font-medium text-ink">Result</h3>
            <RecordBoundary key={run.id} label="result">
              <ResultView res={run.result} jira_ref={run.jira_ref} pr_ref={run.pr_ref} />
            </RecordBoundary>
          </div>
        )}
      </div>

      {/* History */}
      {runs.length > 0 && (
        <div className="mt-8">
          <h2 className="mb-2 text-sm font-medium text-foreground">History</h2>
          <div className="space-y-1.5">
            {runs.map((r) => (
              <button
                key={r.id}
                onClick={() => { if (r.id !== activeRunId) setRun(null); setActiveRunId(r.id); }}
                className={`flex w-full items-center gap-2 rounded-lg border px-3 py-2 text-left text-[12px] ${
                  r.id === activeRunId
                    ? "border-accent-line bg-accent-soft"
                    : "border-line bg-surface hover:bg-hover"
                }`}
              >
                <span className="text-muted">#{r.id}</span>
                <StatusBadge status={r.status} />
                {r.trigger && <span className="text-muted">{r.trigger}</span>}
                <span className="ml-auto text-muted">
                  {r.jira_ref ? `→ ${r.jira_ref}` : r.pr_ref ? `→ PR #${r.pr_ref}` : ""}
                </span>
                <span className="text-muted">{r.finished_at || r.started_at || ""}</span>
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="mt-10 border-t border-line pt-4">
        <button
          onClick={deleteAgent}
          className="rounded-lg border border-danger/35 px-3 py-1.5 text-xs text-danger hover:bg-danger/12"
        >
          Delete agent
        </button>
      </div>
    </div>
  );
}

function Placeholder({ children }: { children: React.ReactNode }) {
  return (
    <div className="rounded-lg border border-line bg-inset p-6 text-center text-[13px] text-ink">
      {children}
    </div>
  );
}

function LogToggle({
  show,
  onToggle,
  log,
  live,
}: {
  show: boolean;
  onToggle: () => void;
  log: string;
  live: boolean;
}) {
  return (
    <>
      <button
        onClick={onToggle}
        className="mt-3 text-[11px] text-muted hover:text-ink"
      >
        {show ? "Hide" : "Show"} technical log
      </button>
      {show && (
        <div className="mt-2">
          <LogTerminal log={log} live={live} />
        </div>
      )}
    </>
  );
}
