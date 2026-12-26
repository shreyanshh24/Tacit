"use client";

import { useCallback, useEffect, useState } from "react";
import ProjectRepository from "@/components/ProjectRepository";
import { useSession, Member } from "@/components/SessionProvider";

export default function SettingsPage() {
  const { team, member, project, isOwner, demo, refresh } = useSession();
  const [members, setMembers] = useState<Member[]>([]);
  const [membersFailed, setMembersFailed] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const isAdmin = member?.role === "Admin";

  const loadMembers = useCallback(async (signal?: AbortSignal) => {
    if (!team) return;
    const res = await fetch(`/api/teams/${team.id}/members`, {signal});
    const data = await res.json();
    if (!res.ok || !Array.isArray(data.members)) throw new Error("Could not load members");
    return data.members;
  }, [team]);

  useEffect(() => {
    const controller = new AbortController();
    loadMembers(controller.signal).then(rows => {
      if (!controller.signal.aborted) {
        setMembers(rows ?? []);
        setMembersFailed(false);
      }
    }).catch(() => {
      if (!controller.signal.aborted) {
        setMembers([]);
        setMembersFailed(true);
      }
    });
    return () => controller.abort();
  }, [loadMembers]);

  async function deleteMember(m: Member) {
    if (!team) return;
    const self = m.id === member?.id;
    if (!confirm(`Remove ${m.name}${self ? " (you)" : ""} from ${team.name}?`)) return;
    setBusy(`m${m.id}`);
    try {
      const res = await fetch(`/api/teams/${team.id}/members/${m.id}`, { method: "DELETE" });
      const data = await res.json();
      if (!res.ok) return alert(data.error || "Failed to remove member");
      if (self) {
        await refresh(); // dropped back to member picker
      } else {
        setMembers(await loadMembers().catch(() => { setMembersFailed(true); return []; }) ?? []);
      }
    } finally {
      setBusy(null);
    }
  }

  const [syncMsg, setSyncMsg] = useState<string | null>(null);
  async function syncSources() {
    setBusy("sync");
    setSyncMsg(null);
    try {
      const res = await fetch("/api/sources/sync", { method: "POST" });
      const data = await res.json();
      if (!res.ok) {
        setSyncMsg(data.error || "Sync failed");
        return;
      }
      setSyncMsg(
        data.docs + data.drive + data.transcript === 0
          ? "No documents found in this project's configured sources."
          : `Synced ${data.docs} repo docs, ${data.drive} local docs, ${data.transcript} transcripts` +
            (data.skipped ? ` (${data.skipped} files skipped)` : "")
      );
    } finally {
      setBusy(null);
    }
  }

  async function deleteProject() {
    if (!project) return;
    if (!confirm(`Delete project "${project.name}" and all its memory? This cannot be undone.`)) return;
    setBusy("project");
    try {
      const res = await fetch(`/api/projects/${project.id}`, { method: "DELETE" });
      const data = await res.json();
      if (!res.ok) return alert(data.error || "Failed to delete project");
      await refresh();
    } finally {
      setBusy(null);
    }
  }

  async function deleteTeam() {
    if (!team) return;
    if (!confirm(`Delete the entire team "${team.name}"? This removes all members, projects and memory. This cannot be undone.`)) return;
    setBusy("team");
    try {
      const res = await fetch(`/api/teams/${team.id}`, { method: "DELETE" });
      const data = await res.json();
      if (!res.ok) return alert(data.error || "Failed to delete team");
      await refresh();
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="mx-auto max-w-4xl px-4 py-12 sm:px-8 sm:py-14">
      <header className="mb-9">
        <h1 className="archive-heading">Team &amp; members</h1>
        <p className="mt-3 text-[15px] text-ink">
          {team?.name} · you are{" "}
          <span className="text-foreground">{member?.name}</span>{" "}
          <span className="rounded bg-surface px-1.5 py-0.5 text-[11px] text-ink">
            {member?.role ?? "Member"}
          </span>
        </p>
      </header>

      {/* Members */}
      <section className="mb-10">
        <p className="mb-3 text-[11px] font-medium uppercase tracking-widest text-muted">
          {membersFailed ? <span role="alert">Could not load members. Reload to try again.</span> : `Members (${members.length})`}
        </p>
        <div className="space-y-2">
          {members.map((m) => {
            const self = m.id === member?.id;
            const canDelete = demo && (isAdmin || self);
            return (
              <div
                key={m.id}
                className="flex items-center justify-between rounded-xl border border-line bg-surface px-4 py-3"
              >
                <div className="flex items-center gap-3">
                  <span className="flex h-8 w-8 items-center justify-center rounded-full bg-surface text-[11px] font-bold text-ink">
                    {m.name.split(" ").map((p) => p[0]).slice(0, 2).join("").toUpperCase()}
                  </span>
                  <div>
                    <p className="text-sm font-medium text-foreground">
                      {m.name} {self && <span className="text-[11px] text-muted">(you)</span>}
                    </p>
                    <p className="text-[11px] text-muted">{m.role ?? "Member"}</p>
                  </div>
                </div>
                {canDelete && (
                  <button
                    onClick={() => deleteMember(m)}
                    disabled={busy === `m${m.id}`}
                    className="rounded-lg border border-danger/35 px-3 py-1.5 text-xs text-danger hover:bg-danger/12 disabled:opacity-50"
                  >
                    {self ? "Leave" : "Remove"}
                  </button>
                )}
              </div>
            );
          })}
        </div>
      </section>

      {project && <ProjectRepository key={project.id} projectId={project.id} demo={demo} owner={isOwner} />}

      {/* Knowledge sources */}
      <section className="mb-10 rounded-xl border border-line bg-surface p-5">
        <p className="mb-1 text-sm font-semibold text-foreground">Knowledge sources</p>
        <p className="mb-4 text-[13px] text-muted">
          Import documents and transcripts from this project&apos;s configured sources.
          The project owner can run a sync.
        </p>
        <div className="flex items-center gap-3">
          <button
            onClick={syncSources}
            disabled={!isOwner || busy === "sync"}
            className="rounded-lg bg-accent px-4 py-2 text-sm font-medium text-accent-ink disabled:opacity-50"
          >
            {busy === "sync" ? "Syncing…" : "Sync sources"}
          </button>
          {syncMsg && <span className="text-[12px] text-ink">{syncMsg}</span>}
        </div>
      </section>

      {/* Danger zone */}
      <section className="rounded-xl border border-danger/35 bg-danger/12 p-5">
        <p className="mb-1 text-sm font-semibold text-danger">Danger zone</p>
        <p className="mb-4 text-[13px] text-muted">These actions are permanent.</p>

        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <div>
              <p className="text-sm text-foreground">Delete this project</p>
              <p className="text-[12px] text-muted">
                {project?.name} — removes its memory and decisions.
              </p>
            </div>
            <button
              onClick={deleteProject}
              disabled={(!isOwner && !isAdmin) || busy === "project"}
              className="rounded-lg border border-danger/35 px-3 py-1.5 text-xs text-danger hover:bg-danger/12 disabled:opacity-40"
              title={!isOwner && !isAdmin ? "Owner or Admin only" : ""}
            >
              {busy === "project" ? "Deleting…" : "Delete project"}
            </button>
          </div>

          <div className="flex items-center justify-between border-t border-line pt-3">
            <div>
              <p className="text-sm text-foreground">Delete team</p>
              <p className="text-[12px] text-muted">
                Removes {team?.name}, all members, projects and memory.
              </p>
            </div>
            <button
              onClick={deleteTeam}
              disabled={!isAdmin || busy === "team"}
              className="rounded-lg border border-danger/35 px-3 py-1.5 text-xs text-danger hover:bg-danger/12 disabled:opacity-40"
              title={!isAdmin ? "Admin only" : ""}
            >
              {busy === "team" ? "Deleting…" : "Delete team"}
            </button>
          </div>
        </div>
      </section>
    </div>
  );
}
