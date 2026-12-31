"use client";

import StoneSlot from "@/components/StoneSlot";
import { useState } from "react";
import ProfileForm from "@/components/ProfileForm";
import ProjectPeople from "@/components/ProjectPeople";
import { teamChanged } from "@/lib/projectTeam";
import ProjectRepository from "@/components/ProjectRepository";
import { useSession } from "@/components/SessionProvider";

export default function SettingsPage() {
  const { team, member, project, isOwner, demo, refresh } = useSession();
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const isAdmin = member?.role === "Admin";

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
          {demo ? team?.name : project?.name} · you are{" "}
          <span className="text-foreground">{member?.name}</span>{" "}
          <span className="rounded bg-surface px-1.5 py-0.5 text-xs text-ink">
            {member?.job ?? member?.role ?? "Member"}
          </span>{" "}
          {!demo && !editing && <button className="text-sm underline" onClick={() => setEditing(true)}>Edit</button>}
        </p>
      </header>

      {editing && (
        <section className="mb-10 border-y border-line py-6" aria-label="Your profile">
          <ProfileForm name={member?.name ?? ""} job={member?.job} action="Save" onCancel={() => setEditing(false)}
            onSaved={async () => { await refresh(); setEditing(false); teamChanged(); }} />
        </section>
      )}
      <ProjectPeople key={`${project?.id}-${member?.name}-${member?.job}`} />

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
      {(demo || isOwner || isAdmin) && <section className="border-t border-danger/50 pt-5">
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

          {demo && <div className="flex items-center justify-between border-t border-line pt-3">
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
          </div>}
        </div>
      </section>}
    </div>
  );
}
