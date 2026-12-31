"use client";

import RecordBoundary from "@/components/RecordBoundary";
import JobQueue,{type QueueRun} from "@/components/JobQueue";
import {cardRun} from "@/lib/agentDisplay";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import {
  AgentType,
  TYPE_LABEL,
  TYPE_DESC,
  StatusBadge,
  Badge,
  sevTone,
  RunResult,
  readRunResult,
} from "@/components/agentUi";

interface LastRun {
  id: number;
  status: string;
  result: RunResult | null;
  jira_ref: string | null;
  pr_ref: string | null;
}

interface Agent {
  id: number;
  type: AgentType;
  name: string;
  config: Record<string, unknown>;
  enabled: boolean;
  schedule_cron: string | null;
  last_run: LastRun | null;
}

export default function AgentsPage() {
  const router = useRouter();
  const [agents, setAgents] = useState<Agent[]>([]);
  const [loading, setLoading] = useState(true);
  const [showNew, setShowNew] = useState(false);

  const [revision, setRevision] = useState(0);
  const [snapshot,setSnapshot]=useState<QueueRun[]>([]);
  const refresh=useCallback(()=>setRevision(n=>n+1),[]);
  const [loadFailed, setLoadFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/agents", { signal: controller.signal })
      .then(async response => {
        if (!response.ok) throw new Error();
        const data = await response.json();
        if (!controller.signal.aborted) {
          setAgents(data.agents ?? []);
          setLoadFailed(false);
        }
      })
      .catch(() => { if (!controller.signal.aborted) setLoadFailed(true); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [revision]);

  return (
    <div className="mx-auto w-full max-w-4xl px-4 py-12 sm:px-8 sm:py-14">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="archive-heading">Agents</h1>
          <p className="mt-3 text-sm text-muted">
            Manage your project&apos;s agents, schedules, and run history.
          </p>
        </div>
        <button
          onClick={() => setShowNew((s) => !s)}
          aria-expanded={showNew}
          className={`rounded-lg border px-3 py-2 text-sm font-medium ${
            showNew ? "border-line-strong bg-surface text-ink hover:bg-hover" : "border-transparent bg-accent text-accent-ink hover:bg-accent-hover"
          }`}
        >
          {showNew ? "Close" : "+ New agent"}
        </button>
      </div>

      <JobQueue onChange={refresh} onSnapshot={setSnapshot}/>
      {showNew && (
        <NewAgentForm
          onCreated={(newId) => {
            setShowNew(false);
            if (newId) router.push(`/agents/${newId}`);
            else setRevision(n => n + 1);
          }}
        />
      )}

      <div className="mt-6 space-y-3">
        {loading ? (
          <p className="text-sm text-muted">Loading…</p>
        ) : loadFailed ? (
          <button onClick={() => setRevision(n => n + 1)}>Could not load agents. Retry</button>
        ) : agents.length === 0 ? (
          <p className="text-sm text-muted">No agents yet. Create one to get started.</p>
        ) : (
          agents.map((a) => (
            <RecordBoundary key={a.id} label="agent">
              <AgentCard
                agent={{...a,last_run:cardRun(a.last_run,snapshot.filter(r=>r.agent_id===a.id))}}
                onOpen={() => router.push(`/agents/${a.id}`)}
                onRun={() =>
                  router.push(
                    a.type === "scrum" || a.type === "pr_quality" ? `/agents/${a.id}` : `/agents/${a.id}?run=1`
                  )
                }
              />
            </RecordBoundary>
          ))
        )}
      </div>
    </div>
  );
}

function AgentCard({
  agent,
  onOpen,
  onRun,
}: {
  agent: Agent;
  onOpen: () => void;
  onRun: () => void;
}) {
  const run = agent.last_run;
  const res = run?.result ? readRunResult(run.result) : null;
  const watchInfo =
    agent.type === "pr_security"
      ? `watching ${String(agent.config.baseBranch || agent.config.branch || "main")}`
      : "";

  return (
    <div className="rounded-xl border border-line bg-surface p-4">
      <div className="flex items-start justify-between gap-3">
        <button onClick={onOpen} className="min-w-0 text-left">
          <div className="flex items-center gap-2">
            <span className="rounded-md bg-accent-soft px-2 py-0.5 text-[11px] font-medium text-accent">
              {TYPE_LABEL[agent.type]}
            </span>
            <span className="text-sm font-medium text-foreground hover:underline">{agent.name}</span>
            {agent.schedule_cron && (
              <span className="rounded bg-surface px-1.5 py-0.5 text-[10px] text-ink">
                ⏱ {agent.schedule_cron}
              </span>
            )}
            {watchInfo && (
              <span className="rounded bg-info/12 px-1.5 py-0.5 text-[10px] text-info">
                👀 {watchInfo}
              </span>
            )}
          </div>
          <p className="mt-1 text-[12px] text-muted">
            {Object.entries(agent.config)
              .map(([k, v]) => `${k}: ${v}`)
              .join(" · ") || TYPE_DESC[agent.type]}
          </p>
        </button>
        <button
          onClick={onRun}
          className="shrink-0 rounded-lg border border-line-strong px-3 py-1.5 text-xs text-foreground hover:bg-hover"
        >
          {agent.type === "scrum" || agent.type === "pr_quality" ? "Open" : "Run now"}
        </button>
      </div>

      {run && (
        <button
          onClick={onOpen}
          className="mt-3 flex w-full flex-wrap items-center gap-2 rounded-lg border border-line bg-inset p-3 text-left"
        >
          <StatusBadge status={run.status} />
          {res?.verdict && (
            <Badge tone={res.verdict === "pass" ? "green" : res.verdict === "fail" ? "red" : "gray"}>
              {res.verdict}
            </Badge>
          )}
          {res?.severity && <Badge tone={sevTone(res.severity)}>severity: {res.severity}</Badge>}
          {run.jira_ref && <span className="text-[11px] text-info">→ {run.jira_ref}</span>}
          {run.pr_ref && <span className="text-[11px] text-info">→ PR #{run.pr_ref}</span>}
          {res?.incomplete && <span className="text-xs text-warning">Some result details are unavailable.</span>}
          {res?.summary && (
            <span className="w-full text-[12px] text-ink">{res.summary}</span>
          )}
        </button>
      )}
    </div>
  );
}

function NewAgentForm({ onCreated }: { onCreated: (newId?: number) => void }) {
  const [type, setType] = useState<AgentType>("tester");
  const [saving, setSaving] = useState(false);
  const [ticketKey, setTicketKey] = useState("");
  const [branch, setBranch] = useState("");
  const [baseBranch, setBaseBranch] = useState("main");
  const [cron, setCron] = useState("0 9 * * *");
  const [folder, setFolder] = useState("data/crm360/01_Meeting_Transcripts");
  const [branches, setBranches] = useState<string[]>([]);
  const [branchError, setBranchError] = useState(false);
  const [pulls, setPulls] = useState<{repo:string; prs:{number:number; title:string; baseRefName:string}[]}>();
  const [prNumber, setPrNumber] = useState("");
  const [decisionDetails, setDecisionDetails] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (type !== "pr_quality") return;
    const controller = new AbortController();
    fetch("/api/github/prs", {cache:"no-store", signal:controller.signal})
      .then(r => r.json())
      .then(data => {
        if (!Array.isArray(data.prs) || !data.repo) throw new Error();
        if (!controller.signal.aborted) setPulls(data);
      })
      .catch(() => { if (!controller.signal.aborted) setError("Cannot load pull requests. Check GitHub access in Settings."); });
    return () => controller.abort();
  }, [type]);

  useEffect(() => {
    fetch("/api/github/branches")
      .then((r) => r.json())
      .then((d) => {
        if (!Array.isArray(d.branches)) throw new Error();
        setBranches(d.branches);
      })
      .catch(() => setBranchError(true));
  }, []);

  async function create() {
    setSaving(true);
    const config: Record<string, unknown> =
      type === "pr_quality"
        ? {repo:pulls?.repo, prNumber:Number(prNumber), decisionDetails}
        : type === "tester"
        ? { branch, ticketKey }
        : type === "pr_security"
          ? { baseBranch }
          : { folder, branch: "main" };
    const body: Record<string, unknown> = { type, config };
    if (type === "scrum" && cron) body.schedule_cron = cron;
    const r = await fetch("/api/agents", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }).then((x) => x.json());
    setSaving(false);
    if (r?.error) { setError(r.error); return; }
    onCreated(r?.id);
  }

  return (
    <div className="mt-4 rounded-xl border border-line bg-surface p-4">
      <div className="flex flex-wrap gap-2" role="group" aria-label="Agent type">
        {(["tester", "pr_quality", "pr_security", "scrum"] as AgentType[]).map((t) => (
          <button
            key={t}
            onClick={() => {
              if (type === t) return;
              setType(t); setError(""); setPulls(undefined); setPrNumber(""); setDecisionDetails(false);
            }}
            aria-pressed={type === t}
            className={`rounded-lg border px-3 py-1.5 text-xs ${
              type === t
                ? "border-accent-line bg-accent-soft text-accent"
                : "border-line bg-inset text-ink hover:bg-hover"
            }`}
          >
            {TYPE_LABEL[t]}
          </button>
        ))}
      </div>
      <p className="mt-2 text-[12px] text-muted">{TYPE_DESC[type]}</p>

      <datalist id="repo-branches">
        {branches.map((b) => (
          <option key={b} value={b} />
        ))}
      </datalist>

      <div className="mt-3 space-y-2">
        {error && <p role="alert" className="text-sm text-muted">{error}</p>}
        {type === "pr_quality" && !error && (!pulls ? <p>Loading open pull requests…</p> :
          <Field label={`Open pull request · ${pulls.repo}`}>
            <select className={inputCls} value={prNumber} onChange={e => setPrNumber(e.target.value)}>
              <option value="">{pulls.prs.length ? "Select a pull request" : "No open pull requests"}</option>
              {pulls.prs.map(pr => <option value={pr.number} key={pr.number}>#{pr.number} {pr.title} → {pr.baseRefName}</option>)}
            </select>
          </Field>)}
        {type === "pr_quality" && !error && pulls && (
          <label className="flex items-start gap-2 text-[12px] text-ink">
            <input type="checkbox" className="mt-0.5" checked={decisionDetails} onChange={e => setDecisionDetails(e.target.checked)} />
            <span>Explain decision conflicts on GitHub. Anyone who can see the pull request will be able to read them. When off, the explanation stays in Tacit.</span>
          </label>
        )}
        {branchError && <p role="alert" className="text-sm text-muted">Could not load branches. Check GitHub access in Settings.</p>}
        {type === "tester" && (
          <>
            <Field label="Branch">
              <input
                list="repo-branches"
                value={branch}
                placeholder="Select or enter a branch"
                onChange={(e) => setBranch(e.target.value)}
                className={inputCls}
              />
            </Field>
            <Field label="Jira ticket">
              <input value={ticketKey} placeholder="Enter a ticket key" onChange={(e) => setTicketKey(e.target.value)} className={inputCls} />
            </Field>
          </>
        )}
        {type === "pr_security" && (
          <Field label="Branch to watch (PRs targeting this branch get reviewed)">
            <input
              list="repo-branches"
              value={baseBranch}
              onChange={(e) => setBaseBranch(e.target.value)}
              className={inputCls}
              placeholder="main"
            />
          </Field>
        )}
        {type === "scrum" && (
          <>
            <p className="text-[12px] text-muted">
              Watches a folder of transcripts. A daily scan processes each new transcript in one
              run, auto-detecting the tickets it mentions (e.g. <code>CRM360-22</code>) and logging
              any decisions.
            </p>
            <Field label="Transcripts folder">
              <input
                value={folder}
                onChange={(e) => setFolder(e.target.value)}
                className={inputCls}
                placeholder="data/crm360/01_Meeting_Transcripts"
              />
            </Field>
            <Field label="Schedule (cron)">
              <input value={cron} onChange={(e) => setCron(e.target.value)} className={inputCls} placeholder="0 9 * * *" />
            </Field>
          </>
        )}
      </div>

      <button
        onClick={create}
        disabled={saving || (type === "tester" && (!branch.trim() || !ticketKey.trim())) || (type === "pr_quality" && !prNumber)}
        className="mt-3 rounded-lg bg-accent px-4 py-2 text-sm font-medium text-accent-ink disabled:opacity-50"
      >
        {saving ? "Creating…" : "Create agent"}
      </button>
    </div>
  );
}

const inputCls =
  "w-full rounded-lg border border-line-strong bg-surface px-3 py-2 text-sm text-foreground focus:border-accent";

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1 block text-[11px] text-muted">{label}</span>
      {children}
    </label>
  );
}
