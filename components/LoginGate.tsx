"use client";

import { useEffect, useState } from "react";
import Sidebar, { TacitMark } from "./Sidebar";
import StoneSlot from "./StoneSlot";
import TopBar from "./TopBar";
import GoogleSignIn from "./GoogleSignIn";
import OpenProject from "./OpenProject";
import ProfileForm from "./ProfileForm";
import SignOut from "./SignOut";
import ThemePicker from "./ThemePicker";
import { useSession, Team, Member, Project } from "./SessionProvider";

export default function LoginGate({ children }: { children: React.ReactNode }) {
  const { loading, team, member, project, setSession, refresh, demo } = useSession();
  const [editing, setEditing] = useState(false);

  if (loading) {
    return <Splash label="Loading Tacit…" />;
  }

  if (!demo && (!team || !member)) {
    return (
      <AuthShell title="Sign in to Tacit" subtitle="Use your Google account to open your private workspace.">
        <GoogleSignIn />
      </AuthShell>
    );
  }

  if (!team) {
    return (
      <AuthShell
        step={1}
        title="Sign in to your workspace"
        subtitle="Pick your team, or create a new one."
      >
        <TeamStep onPick={(t) => setSession({ teamId: t.id, memberId: null, projectId: null })} />
      </AuthShell>
    );
  }

  if (!member) {
    return (
      <AuthShell
        step={2}
        title={`Who's signing in to ${team.name}?`}
        subtitle="Choose your member profile so your activity is attributed to you."
        onBack={() => setSession({ teamId: null, memberId: null, projectId: null })}
      >
        <MemberStep team={team} onPick={(m) => setSession({ memberId: m.id })} />
      </AuthShell>
    );
  }

  if (!demo && !member.job) {
    return (
      <AuthShell title="Welcome to Tacit" subtitle="Tell your team who you are. You can change this later.">
        <ProfileForm name={member.name} action="Continue" onSaved={refresh} />
        <div className="mt-6"><SignOut className="text-xs text-muted underline" /></div>
      </AuthShell>
    );
  }

  if (!project && !demo && editing) {
    return (
      <AuthShell title="Your name and role" subtitle="Your team sees these. Your role is a label and does not change what you can open.">
        <ProfileForm name={member.name} job={member.job} action="Save" onCancel={() => setEditing(false)}
          onSaved={async () => { await refresh(); setEditing(false); }} />
      </AuthShell>
    );
  }

  if (!project && !demo) {
    return (
      <AuthShell title="Open a project" subtitle="A project holds what one team has decided. Join your team's, or start one and invite them.">
        <OpenProject key={member.id} />
        <div className="mt-8 flex flex-wrap items-center gap-x-5 gap-y-2 text-sm text-muted">
          <span className="basis-full truncate">{member.name}, {member.job} · {member.email}</span>
          <button className="underline" onClick={() => setEditing(true)}>Change name or role</button>
          <SignOut className="underline" />
        </div>
      </AuthShell>
    );
  }

  if (!project) {
    return (
      <AuthShell
        step={3}
        title="Open a project"
        subtitle="Projects hold your memory. Create one (you'll own it and connect Jira) or open an existing one."
        onBack={() => setSession({ memberId: null })}
      >
        <ProjectStep onPick={(p) => setSession({ projectId: p.id })} onCreated={refresh} />
      </AuthShell>
    );
  }

  // Fully authenticated — render the app shell.
  return (
    <div className="workspace-shell">
      <Sidebar />
      <div className="flex min-w-0 flex-1 flex-col">
        <TopBar />
        <main className="flex-1 min-w-0">{children}</main>
      </div>
    </div>
  );
}

/* ----------------------------- shared UI ------------------------------ */

function Splash({ label }: { label: string }) {
  return (
    <div className="flex min-h-screen items-center justify-center">
      <div className="flex items-center gap-3 text-muted">
        <span className="flex gap-1">
          <span className="tacit-dot h-2 w-2 rounded-full bg-accent" style={{ animationDelay: "0ms" }} />
          <span className="tacit-dot h-2 w-2 rounded-full bg-accent" style={{ animationDelay: "200ms" }} />
          <span className="tacit-dot h-2 w-2 rounded-full bg-accent" style={{ animationDelay: "400ms" }} />
        </span>
        {label}
      </div>
    </div>
  );
}

function AuthShell({
  step,
  title,
  subtitle,
  onBack,
  children,
}: {
  step?: number;
  title: string;
  subtitle: string;
  onBack?: () => void;
  children: React.ReactNode;
}) {
  return (
    <div className="auth-shell">
      <StoneSlot className="stone-auth" />
      <div className="auth-panel">
        <div className="mb-8 flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <TacitMark />
            <div>
              <div className="text-lg font-semibold tracking-tight text-foreground">Tacit</div>
              <div className="text-xs text-muted">A company that never forgets.</div>
            </div>
          </div>
          <ThemePicker />
        </div>

        {step && <>
        <div className="mb-1 flex items-center gap-2">
          {[1, 2, 3].map((s) => (
            <span
              key={s}
              className={`h-1 flex-1 rounded-full ${s <= step ? "bg-accent" : "bg-hover"}`}
            />
          ))}
        </div>
        <p className="mb-5 text-xs text-muted">Step {step} of 3</p>
        </>}

        <h1 className="archive-heading">{title}</h1>
        <p className="mt-1.5 text-sm text-ink">{subtitle}</p>

        <div className="mt-6">{children}</div>

        {onBack && (
          <button onClick={onBack} className="mt-5 text-xs text-muted hover:text-accent">
            ‹ Back
          </button>
        )}
      </div>
    </div>
  );
}

function PickList<T extends { id: number; name: string }>({
  items,
  onPick,
  emptyLabel,
  subtitleFor,
}: {
  items: T[];
  onPick: (item: T) => void;
  emptyLabel: string;
  subtitleFor?: (item: T) => string | null;
}) {
  if (items.length === 0) {
    return <p className="rounded-lg border border-line bg-surface px-4 py-3 text-sm text-muted">{emptyLabel}</p>;
  }
  return (
    <div className="flex flex-col gap-2">
      {items.map((item) => (
        <button
          key={item.id}
          onClick={() => onPick(item)}
          className="flex items-center justify-between rounded-xl border border-line bg-surface px-4 py-3 text-left transition-colors hover:border-accent-line hover:bg-accent-soft"
        >
          <span>
            <span className="block text-sm font-medium text-foreground">{item.name}</span>
            {subtitleFor && subtitleFor(item) && (
              <span className="block text-xs text-muted">{subtitleFor(item)}</span>
            )}
          </span>
          <span className="text-muted">›</span>
        </button>
      ))}
    </div>
  );
}

function CreateRow({
  placeholder,
  onCreate,
}: {
  placeholder: string;
  onCreate: (name: string) => Promise<void>;
}) {
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  async function go() {
    if (!name.trim() || busy) return;
    setBusy(true);
    try {
      await onCreate(name.trim());
      setName("");
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="mt-4 flex gap-2">
      <input
        value={name}
        onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => e.key === "Enter" && go()}
        placeholder={placeholder}
        className="field flex-1"
      />
      <button
        onClick={go}
        disabled={!name.trim() || busy}
        className="button-main"
      >
        {busy ? "…" : "Create"}
      </button>
    </div>
  );
}

/* ------------------------------ steps -------------------------------- */

function TeamStep({ onPick }: { onPick: (t: Team) => void }) {
  const [teams, setTeams] = useState<Team[]>([]);
  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/teams", { signal: controller.signal })
      .then(res => res.json())
      .then(data => setTeams(data.teams ?? []))
      .catch(() => { if (!controller.signal.aborted) setTeams([]); });
    return () => controller.abort();
  }, []);

  return (
    <>
      <PickList items={teams} onPick={onPick} emptyLabel="No teams yet — create the first one below." />
      <CreateRow
        placeholder="New team name (e.g. NimbusPay)"
        onCreate={async (name) => {
          const res = await fetch("/api/teams", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ name }),
          });
          const data = await res.json();
          if (data.team) onPick(data.team);
        }}
      />
    </>
  );
}

const ROLES = ["Admin", "Product Manager", "Engineer", "Designer", "Stakeholder"];

function MemberStep({ team, onPick }: { team: Team; onPick: (m: Member) => void }) {
  const [members, setMembers] = useState<Member[]>([]);
  const [name, setName] = useState("");
  const [role, setRole] = useState("Engineer");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    fetch(`/api/teams/${team.id}/members`, { signal: controller.signal })
      .then(res => res.json())
      .then(data => setMembers(data.members ?? []))
      .catch(() => { if (!controller.signal.aborted) setMembers([]); });
    return () => controller.abort();
  }, [team.id]);

  const isFirst = members.length === 0;

  async function create() {
    if (!name.trim() || busy) return;
    setBusy(true);
    try {
      const res = await fetch(`/api/teams/${team.id}/members`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: name.trim(), role }),
      });
      const data = await res.json();
      if (data.member) onPick(data.member);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <PickList
        items={members}
        onPick={onPick}
        emptyLabel="No members yet — add yourself below."
        subtitleFor={(m) => (m as Member).role ?? null}
      />
      <div className="mt-4 space-y-2">
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && create()}
          placeholder="Your name"
          className="field"
        />
        <div className="flex gap-2">
          <select
            value={isFirst ? "Admin" : role}
            onChange={(e) => setRole(e.target.value)}
            disabled={isFirst}
            className="field flex-1 disabled:opacity-60"
          >
            {ROLES.map((r) => (
              <option key={r} value={r}>
                {r}
              </option>
            ))}
          </select>
          <button
            onClick={create}
            disabled={!name.trim() || busy}
            className="button-main"
          >
            {busy ? "…" : "Add"}
          </button>
        </div>
        {isFirst && (
          <p className="text-xs text-muted">
            The first member becomes the team Admin.
          </p>
        )}
      </div>
    </>
  );
}

function ProjectStep({
  onPick,
  onCreated,
}: {
  onPick: (p: Project) => void;
  onCreated: () => void;
}) {
  const [projects, setProjects] = useState<Project[]>([]);
  const [loadingSample, setLoadingSample] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/projects", { signal: controller.signal })
      .then(res => res.json())
      .then(data => setProjects(data.projects ?? []))
      .catch(() => { if (!controller.signal.aborted) setProjects([]); });
    return () => controller.abort();
  }, []);

  async function loadSample() {
    if (loadingSample) return;
    setLoadingSample(true);
    try {
      const res = await fetch("/api/projects/sample", { method: "POST" });
      const data = await res.json();
      if (data.project) {
        onCreated(); // refresh session (endpoint already set projectId)
        onPick(data.project);
      }
    } finally {
      setLoadingSample(false);
    }
  }

  return (
    <>
      <PickList
        items={projects}
        onPick={onPick}
        emptyLabel="No projects yet — create one below, or load the sample."
        subtitleFor={(p) => (p.jira_project_key ? `Jira: ${p.jira_project_key}` : "Not connected to Jira")}
      />
      <CreateRow
        placeholder="New project name"
        onCreate={async (name) => {
          const res = await fetch("/api/projects", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ name }),
          });
          const data = await res.json();
          onCreated();
          if (data.project) onPick(data.project);
        }}
      />
      <button
        onClick={loadSample}
        disabled={loadingSample}
        className="mt-4 w-full rounded-xl border border-accent-line bg-accent-soft px-4 py-2.5 text-sm text-accent transition-colors hover:bg-hover disabled:opacity-50"
      >
        {loadingSample ? "Loading sample (embedding + extracting)…" : "✦ Load NimbusPay sample project"}
      </button>
      <p className="mt-2 text-xs text-muted">
        The sample is a self-contained demo dataset. New projects start empty and fill from
        your Jira imports and captured docs.
      </p>
    </>
  );
}
