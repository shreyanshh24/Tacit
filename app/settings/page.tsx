"use client";

import StoneSlot from "@/components/StoneSlot";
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
    <div className="page">
      <StoneSlot className="stone-settings" />
      <header className="mb-9">
        <h1 className="archive-heading">Team &amp; members</h1>
        <p className="page-lede">
          {team?.name} · you are{" "}
          <span className="text-foreground">{member?.name}</span>{" "}
          <span className="rounded bg-surface px-1.5 py-0.5 text-xs text-ink">
            {member?.role ?? "Member"}
          </span>
        </p>
      </header>

      {/* Members */}
      <section className="mb-10">
        <p className="section-heading">
          {membersFailed ? <span role="alert">Could not load members. Reload to try again.</span> : `Members (${members.length})`}
        </p>
        <div className="ledger">
          {members.map((m) => {
            const self = m.id === member?.id;
            const canDelete = demo && (isAdmin || self);
            return (
              <div
                key={m.id}
                className="ledger-row flex items-center justify-between"
              >
                <div className="flex items-center gap-3">
                  <span className="person">
                    {m.name.split(" ").map((p) => p[0]).slice(0, 2).join("").toUpperCase()}
                  </span>
                  <div>
                    <p className="text-sm font-medium text-foreground">
                      {m.name} {self && <span className="text-xs text-muted">(you)</span>}
                    </p>
                    <p className="text-xs text-muted">{m.role ?? "Member"}</p>
                  </div>
                </div>
                {canDelete && (
                  <button
                    onClick={() => deleteMember(m)}
                    disabled={busy === `m${m.id}`}
                    className="rounded-full border border-danger/35 px-3 py-1.5 text-xs text-danger hover:bg-danger/12 disabled:opacity-50"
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
      <section className="mb-10 border-t border-line pt-5">
        <p className="section-heading">Knowledge sources</p>
        <p className="mb-4 text-sm text-muted">
          Import documents and transcripts from this project&apos;s configured sources.
          The project owner can run a sync.
        </p>
        <div className="flex items-center gap-3">
          <button
            onClick={syncSources}
            disabled={!isOwner || busy === "sync"}
            className="button-main"
          >
            {busy === "sync" ? "Syncing…" : "Sync sources"}
          </button>
          {syncMsg && <span className="text-xs text-ink">{syncMsg}</span>}
        </div>
      </section>

      {/* Danger zone */}
      <section className="border-t border-danger/50 pt-5">
        <p className="section-heading text-danger">Danger zone</p>
        <p className="mb-4 text-sm text-muted">These actions are permanent.</p>

        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <div>
              <p className="text-sm text-foreground">Delete this project</p>
              <p className="text-xs text-muted">
                {project?.name} — removes its memory and decisions.
              </p>
            </div>
            <button
              onClick={deleteProject}
              disabled={(!isOwner && !isAdmin) || busy === "project"}
              className="rounded-full border border-danger/35 px-3 py-1.5 text-xs text-danger hover:bg-danger/12 disabled:opacity-40"
              title={!isOwner && !isAdmin ? "Owner or Admin only" : ""}
            >
              {busy === "project" ? "Deleting…" : "Delete project"}
            </button>
          </div>

          <div className="flex items-center justify-between border-t border-line pt-3">
            <div>
              <p className="text-sm text-foreground">Delete team</p>
              <p className="text-xs text-muted">
                Removes {team?.name}, all members, projects and memory.
              </p>
            </div>
            <button
              onClick={deleteTeam}
              disabled={!isAdmin || busy === "team"}
              className="rounded-full border border-danger/35 px-3 py-1.5 text-xs text-danger hover:bg-danger/12 disabled:opacity-40"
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
