"use client";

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

  const load = useCallback(async () => {
    const r = await fetch("/api/agents").then((x) => x.json());
    setAgents(r.agents ?? []);
    setLoading(false);
  }, []);
  useEffect(() => {
    load();
  }, [load]);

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

      {showNew && (
        <NewAgentForm
          onCreated={(newId) => {
            setShowNew(false);
            if (newId) router.push(`/agents/${newId}`);
            else load();
          }}
        />
      )}

      <div className="mt-6 space-y-3">
        {loading ? (
          <p className="text-sm text-muted">Loading…</p>
        ) : agents.length === 0 ? (
          <p className="text-sm text-muted">No agents yet. Create one to get started.</p>
        ) : (
          agents.map((a) => (
            <AgentCard
              key={a.id}
              agent={a}
              onOpen={() => router.push(`/agents/${a.id}`)}
              onRun={() =>
                router.push(
                  a.type === "scrum" ? `/agents/${a.id}` : `/agents/${a.id}?run=1`
                )
              }
            />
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
  const res = run?.result;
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
          {agent.type === "scrum" ? "Open" : "Run now"}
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
  const [ticketKey, setTicketKey] = useState("CRM360-22");
  const [branch, setBranch] = useState("feature/contacts-api");
  const [baseBranch, setBaseBranch] = useState("main");
  const [cron, setCron] = useState("0 9 * * *");
  const [folder, setFolder] = useState("data/crm360/01_Meeting_Transcripts");
  const [branches, setBranches] = useState<string[]>([]);

  useEffect(() => {
    fetch("/api/github/branches")
      .then((r) => r.json())
      .then((d) => setBranches(d.branches ?? []));
  }, []);

  async function create() {
    setSaving(true);
    const config: Record<string, unknown> =
      type === "tester"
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
    onCreated(r?.id);
  }

  return (
    <div className="mt-4 rounded-xl border border-line bg-surface p-4">
      <div className="flex flex-wrap gap-2" role="group" aria-label="Agent type">
        {(["tester", "pr_security", "scrum"] as AgentType[]).map((t) => (
          <button
            key={t}
            onClick={() => setType(t)}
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
        {type === "tester" && (
          <>
            <Field label="Branch">
              <input
                list="repo-branches"
                value={branch}
                onChange={(e) => setBranch(e.target.value)}
                className={inputCls}
              />
            </Field>
            <Field label="Jira ticket">
              <input value={ticketKey} onChange={(e) => setTicketKey(e.target.value)} className={inputCls} />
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
        disabled={saving}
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
