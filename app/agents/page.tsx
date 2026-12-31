"use client";

import RecordBoundary from "@/components/RecordBoundary";
import JobQueue,{type QueueRun} from "@/components/JobQueue";
import {cardRun} from "@/lib/agentDisplay";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import ConflictRings, { type Conflict } from "@/components/ConflictRings";
import type { RingDecision } from "@/lib/rings";
import { agentNote, agentState, agentTitle, describeAgent, prNumber, tally } from "@/lib/agentRows";
import { AGENT_COLORS, agentCode, type AgentColor } from "@/lib/agentColors";
import { ago } from "@/lib/dates";
import AgentBadge from "@/components/AgentBadge";
import BranchPicker from "@/components/BranchPicker";
import Chevron from "@/components/Chevron";
import Prose from "@/components/Prose";
import SearchBox from "@/components/SearchBox";
import { useSession } from "@/components/SessionProvider";
import {
  AgentType,
  TYPE_LABEL,
  TYPE_DESC,
  RunResult,
  readRunResult,
} from "@/components/agentUi";

interface LastRun {
  id: number;
  status: string;
  result: RunResult | null;
  started_at?: string | null;
  finished_at?: string | null;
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
  const { sample } = useSession();
  const router = useRouter();
  const [agents, setAgents] = useState<Agent[]>([]);
  const [loading, setLoading] = useState(true);
  const [showNew, setShowNew] = useState(false);
  const [startPr, setStartPr] = useState(0);

  const [revision, setRevision] = useState(0);
  const [snapshot,setSnapshot]=useState<QueueRun[]>([]);
  const refresh=useCallback(()=>setRevision(n=>n+1),[]);
  const [loadFailed, setLoadFailed] = useState(false);
  const [decisions, setDecisions] = useState<RingDecision[]>([]);
  const [pulls, setPulls] = useState<{ number: number; title: string }[]>([]);
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState<AgentType | "none" | "">("");
  // The rings and pull request names add context. The page works without them.
  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/decisions", { signal: controller.signal }).then(r => r.ok ? r.json() : null)
      .then(d => { if (!controller.signal.aborted && Array.isArray(d?.decisions)) setDecisions(d.decisions.filter((x: RingDecision) => x.decision)); })
      .catch(() => {});
    return () => controller.abort();
  }, [revision]);
  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/github/prs", { signal: controller.signal }).then(r => r.ok ? r.json() : null)
      .then(d => { if (!controller.signal.aborted && Array.isArray(d?.prs)) setPulls(d.prs); })
      .catch(() => {});
    return () => controller.abort();
  }, []);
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

  const rows = agents.map(a => {
    const run = cardRun(a.last_run, snapshot.filter(r => r.agent_id === a.id));
    const result = run?.result ? readRunResult(run.result) : null;
    const when = run && run.id === a.last_run?.id ? ago(a.last_run.finished_at ?? a.last_run.started_at) : "";
    const pr = prNumber(a, run);
    const change = agentTitle(a, TYPE_LABEL[a.type], pulls.find(p => p.number === pr)?.title || result?.title);
    return { agent: a, run, result, when, pr, change, state: agentState(run, result) };
  }).sort((a, b) => a.state.rank - b.state.rank || (b.run?.id ?? 0) - (a.run?.id ?? 0));
  const words = (query || "").toLowerCase().split(/\s+/).filter(Boolean);
  const matches = rows.filter(r => {
    const text = [agentCode(r.agent.type, r.agent.id), TYPE_LABEL[r.agent.type], r.change, r.agent.name, r.pr ? "#" + r.pr : "",
      describeAgent(r.agent), r.state.label, r.result?.summary].join(" ").toLowerCase();
    return words.every(word => text.includes(word));
  });
  // One kind of agent is open at a time, starting with the one that needs you most.
  const openType = picked || rows[0]?.agent.type;
  const drifting = rows.filter(r => r.run?.status === "done" && r.result?.conflicts?.length);
  const conflicts: Conflict[] = drifting.flatMap(r => r.result!.conflicts!.map(c => ({
    key: r.run!.id + "-" + c.decisionId, agentId: r.agent.id, runId: r.run!.id, pr: r.pr, repo: String(r.agent.config.repo ?? ""),
    change: r.change, decisionId: c.decisionId ?? 0, decisionTitle: c.title ?? "A saved decision",
    code: c.code || c.explanation || "Goes against this decision.", when: r.when,
  })));

  return (
    <div className="agents-page">
      {!loading && !loadFailed && (
        <RecordBoundary label="conflicts">
          <ConflictRings conflicts={conflicts} changes={drifting.length} decisions={decisions}
            working={rows.some(r => r.state.tone === "active")}
            compared={rows.filter(r => r.result?.decisionsChecked).length}
            reviewed={rows.filter(r => r.agent.type === "pr_quality" && r.run?.status === "done").length}
            waiting={pulls.filter(p => !rows.some(r => r.agent.type === "pr_quality" && r.pr === p.number))}
            onCheck={pr => {
              setStartPr(pr);
              setShowNew(true);
              requestAnimationFrame(() => document.getElementById("new-agent")?.scrollIntoView({ behavior: "smooth", block: "center" }));
            }} />
        </RecordBoundary>
      )}

      <div className="agents-head">
        <h2 className="section-heading">{sample ? "Example reviews" : "Your agents"}</h2>
        {rows.length > 0 && <SearchBox value={query || ""} onChange={setQuery} label="Search agents, pull requests or branches" />}
        {!sample && <button
          onClick={() => { setStartPr(0); setShowNew((s) => !s); }}
          aria-expanded={showNew}
          className={showNew ? "button-quiet" : "button-main"}
        >
          {showNew ? "Close" : "New agent"}
        </button>}
      </div>
      {showNew && (
        <NewAgentForm
          key={startPr}
          startPr={startPr}
          onCreated={(newId) => {
            setShowNew(false);
            if (newId) router.push(`/agents/${newId}`);
            else setRevision(n => n + 1);
          }}
        />
      )}

      <div className="agents-list">
        {loading ? (
          <p className="py-4 text-sm text-muted">Loading…</p>
        ) : loadFailed ? (
          <button className="py-4 underline" onClick={() => setRevision(n => n + 1)}>Could not load agents. Retry</button>
        ) : agents.length === 0 ? (
          <p className="py-4 text-sm text-muted">No agents yet. Create one to get started.</p>
        ) : (
          <>
            {words.length > 0 && !matches.length && <p className="py-5 text-ink">No agent matches that.</p>}
            {TYPES.filter(type => !sample || type === "pr_quality").map(type => {
              const mine = matches.filter(r => r.agent.type === type);
              if (words.length > 0 && !mine.length) return null;
              const open = words.length > 0 || openType === type;
              return (
                <section key={type} className="agent-type">
                  <h3>
                    <button type="button" aria-expanded={open} disabled={words.length > 0 || !mine.length} className="agent-type-bar"
                      onClick={() => setPicked(open ? "none" : type)}>
                      <span className="agent-type-name">{TYPE_LABEL[type]}</span>
                      <span className="agent-type-count">{mine.length}</span>
                      <span className="agent-type-tally">{mine.length ? tally(mine.map(r => r.state)) : "None yet"}</span>
                      {mine.length > 0 && <Chevron open={open} />}
                    </button>
                  </h3>
                  {open && mine.map(row => (
                    <RecordBoundary key={row.agent.id} label="agent">
                      <AgentRow
                        {...row}
                        onOpen={() => router.push(`/agents/${row.agent.id}`)}
                        onRun={() => router.push(`/agents/${row.agent.id}?run=1`)}
                        onDeleted={refresh}
                      />
                    </RecordBoundary>
                  ))}
                </section>
              );
            })}
          </>
        )}
      </div>

      {!sample && <JobQueue onChange={refresh} onSnapshot={setSnapshot}/>}
    </div>
  );
}

const TYPES: AgentType[] = ["pr_quality", "pr_security", "tester", "scrum"];

function AgentRow({ agent, run, result, when, pr, change, state, onOpen, onRun, onDeleted }: {
  agent: Agent; run: LastRun | null; result: ReturnType<typeof readRunResult> | null; when: string; pr: number; change: string;
  state: ReturnType<typeof agentState>; onOpen: () => void; onRun: () => void; onDeleted: () => void;
}) {
  const { sample } = useSession();
  const opensOnly = agent.type === "scrum" || agent.type === "pr_quality";
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const code = agentCode(agent.type, agent.id);
  async function remove() {
    setBusy(true);
    setError("");
    const response = await fetch(`/api/agents/${agent.id}`, { method: "DELETE" }).catch(() => null);
    setBusy(false);
    if (response?.ok) return onDeleted();
    const data = await response?.json().catch(() => null);
    setError(data?.error ?? "Could not delete this agent. Try again.");
  }
  return (
    <div className="agent-row">
      <AgentBadge type={agent.type} id={agent.id} config={agent.config} />
      <button type="button" onClick={onOpen} className="agent-row-main">
        <span className="agent-row-title">{change}</span>
        <span className="agent-row-meta">{[agent.type === "pr_quality" && pr > 0 && "Pull request " + pr, agentNote(agent, TYPE_LABEL[agent.type])].filter(Boolean).join(" · ")}</span>
        {result?.summary && <span className="agent-row-summary"><Prose>{result.summary}</Prose></span>}
        {result?.incomplete && <span className="text-xs text-warning">Some result details are unavailable.</span>}
      </button>
      <div className="agent-row-state">
        <span data-tone={state.tone}>{state.label}</span>
        <span className="text-xs text-muted">
          {[when, run?.jira_ref && "posted to " + run.jira_ref, run?.pr_ref && "commented on #" + run.pr_ref].filter(Boolean).join(" · ")}
        </span>
      </div>
      <div className="agent-row-actions">
        <button type="button" onClick={opensOnly ? onOpen : onRun} className="agent-row-action">{opensOnly ? "Open" : "Run now"}</button>
        {!sample && <button type="button" onClick={() => { setAsking(!asking); setError(""); }} aria-expanded={asking} aria-label={"Delete " + code} title="Delete" className="icon-button">
          <svg aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" fill="none">
            <path d="M4 7h16M9 7V4h6v3m-8 0 1 13h8l1-13M10 11v5m4-5v5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>}
      </div>
      {asking && (
        <div className="agent-row-ask">
          <p>Delete {code} and all its runs? Comments already posted on GitHub or Jira stay there.</p>
          {error && <p role="alert" className="text-danger">{error}</p>}
          <div className="flex gap-3">
            <button type="button" disabled={busy} onClick={remove} className="button-quiet text-danger">{busy ? "Deleting…" : "Delete agent"}</button>
            <button type="button" disabled={busy} onClick={() => setAsking(false)} className="button-quiet">Keep it</button>
          </div>
        </div>
      )}
    </div>
  );
}

function NewAgentForm({ onCreated, startPr }: { onCreated: (newId?: number) => void; startPr: number }) {
  const { hosted } = useSession();
  const [type, setType] = useState<AgentType>(startPr || hosted ? "pr_quality" : "tester");
  const [post, setPost] = useState(false);
  const [saving, setSaving] = useState(false);
  const [color, setColor] = useState<AgentColor | "">("");
  const [ticketKey, setTicketKey] = useState("");
  const [branch, setBranch] = useState("");
  const [baseBranch, setBaseBranch] = useState("main");
  const [cron, setCron] = useState("0 9 * * *");
  const [folder, setFolder] = useState("data/crm360/01_Meeting_Transcripts");
  const [branches, setBranches] = useState<string[]>([]);
  const [branchError, setBranchError] = useState(false);
  const [pulls, setPulls] = useState<{repo:string; prs:{number:number; title:string; baseRefName:string}[]}>();
  const [prNumber, setPrNumber] = useState(startPr ? String(startPr) : "");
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
    config.color = color;
    config.post = post;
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
    <div id="new-agent" className="mt-5 max-w-3xl rounded-xl bg-surface p-6">
      <div className="flex flex-wrap gap-2" role="group" aria-label="Agent type">
        {((hosted ? ["pr_quality"] : ["tester", "pr_quality", "pr_security", "scrum"]) as AgentType[]).map((t) => (
          <button
            key={t}
            onClick={() => {
              if (type === t) return;
              setType(t); setError(""); setPulls(undefined); setPrNumber(""); setDecisionDetails(false);
            }}
            aria-pressed={type === t}
            className="choice"
          >
            {TYPE_LABEL[t]}
          </button>
        ))}
      </div>
      <p className="mt-2 text-xs text-muted">{TYPE_DESC[type]}</p>
      {hosted && <p className="mt-2 text-xs text-muted">The other agents need programs on your own computer, so they are not available online.</p>}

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
          <label className="flex items-start gap-2 text-xs text-ink">
            <input type="checkbox" className="mt-0.5" checked={decisionDetails} onChange={e => setDecisionDetails(e.target.checked)} />
            <span>Explain decision conflicts on GitHub. Anyone who can see the pull request will be able to read them. When off, the explanation stays in Tacit.</span>
          </label>
        )}
        {branchError && <p role="alert" className="text-sm text-muted">Could not load branches. Check GitHub access in Settings.</p>}
        {type === "tester" && (
          <>
            <Field label="Branch">
              <BranchPicker value={branch} onChange={setBranch} branches={branches} placeholder="Select or enter a branch" />
            </Field>
            <Field label="Jira ticket">
              <input value={ticketKey} placeholder="Enter a ticket key" onChange={(e) => setTicketKey(e.target.value)} className={inputCls} />
            </Field>
          </>
        )}
        {type === "pr_security" && (
          <Field label="Branch to watch (PRs targeting this branch get reviewed)">
            <BranchPicker value={baseBranch} onChange={setBaseBranch} branches={branches} placeholder="main" />
          </Field>
        )}
        {type === "scrum" && (
          <>
            <p className="text-xs text-muted">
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

      <label className="mt-4 flex items-start gap-2 text-xs text-ink">
        <input type="checkbox" className="mt-0.5" checked={post} onChange={e => setPost(e.target.checked)} />
        <span>Post to {type === "tester" || type === "scrum" ? "Jira" : "GitHub"} without asking. When off, you read the result first and post it with one click.</span>
      </label>

      <fieldset className="mt-5">
        <legend className="text-xs text-muted">Pick a colour. It stays with this agent for good.</legend>
        <div className="swatches">
          {(Object.keys(AGENT_COLORS) as AgentColor[]).map(name => (
            <label key={name} title={name[0].toUpperCase() + name.slice(1)}>
              <input type="radio" name="agent-color" value={name} checked={color === name} onChange={() => setColor(name)} aria-label={name} />
              <span style={{ backgroundColor: AGENT_COLORS[name] }}>{agentCode(type)}</span>
            </label>
          ))}
        </div>
      </fieldset>

      <button
        onClick={create}
        disabled={saving || !color || (type === "tester" && (!branch.trim() || !ticketKey.trim())) || (type === "pr_quality" && !prNumber)}
        className="button-main mt-5"
      >
        {saving ? "Creating…" : "Create agent"}
      </button>
    </div>
  );
}

const inputCls = "field";

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1 block text-xs text-muted">{label}</span>
      {children}
    </label>
  );
}
