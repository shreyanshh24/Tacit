"use client";

import { useEffect, useState } from "react";
import { useSession } from "./SessionProvider";

interface ProjectLite {
  id: number;
  name: string;
  jira_project_key: string | null;
}

export default function ProjectSwitcher() {
  const { project, setSession } = useSession();
  const [open, setOpen] = useState(false);
  const [projects, setProjects] = useState<ProjectLite[]>([]);
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState<string | null>(null);
  const [createError, setCreateError] = useState("");

  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    fetch("/api/projects", {signal: controller.signal})
      .then(async response => {
        const data = await response.json();
        if (!response.ok || !Array.isArray(data.projects)) throw new Error();
        if (!controller.signal.aborted) {
          setProjects(data.projects);
          setFailed(false);
        }
      }).catch(() => {
        if (!controller.signal.aborted) {
          setProjects([]);
          setFailed(true);
        }
      });
    return () => controller.abort();
  }, [open]);

  async function switchTo(id: number) {
    if (id === project?.id) {
      setOpen(false);
      return;
    }
    setOpen(false);
    await setSession({ projectId: id });
  }

  async function newProject(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const name = draft?.trim();
    if (!name || busy) return;
    setBusy(true);
    setCreateError("");
    try {
      const response = await fetch("/api/projects", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name }),
      });
      const data = await response.json();
      if (!response.ok || !data.project?.id) {
        setCreateError(typeof data.error === "string" ? data.error : "Could not create project. Try again.");
        return;
      }
      setDraft(null);
      setProjects(rows => [...rows, data.project]);
      try {
        await switchTo(data.project.id);
      } catch {
        setCreateError("Project created. Select it from the list to open it.");
        setOpen(true);
      }
    } catch {
      setCreateError("Could not confirm creation. Check the project list before retrying.");
    } finally {
      setBusy(false);
    }
  }

  async function loadSample() {
    setBusy(true);
    const d = await fetch("/api/projects/sample", { method: "POST" }).then((r) => r.json());
    setBusy(false);
    setOpen(false);
    const id = d.project?.id ?? d.projectId;
    if (id) await setSession({ projectId: id });
  }

  return (
    <div className="relative min-w-0" onKeyDown={e => { if (e.key === "Escape") setOpen(false); }}>
      <button
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="flex max-w-full items-center gap-1.5 font-medium text-foreground hover:text-accent"
        title="Switch project"
      >
        <span className="truncate">{project?.name ?? "Select project"}</span>
        <span className={`text-muted transition-transform ${open ? "rotate-180" : ""}`}>⌄</span>
      </button>

      {open && (
        <>
          <div className="fixed inset-0 z-10" onClick={() => setOpen(false)} />
          <div className="absolute left-0 top-8 z-20 w-64 max-w-[calc(100vw-2rem)] overflow-hidden rounded-xl border border-line-strong bg-surface shadow-2xl">
            <p className="border-b border-line px-3 py-2 text-[10px] uppercase tracking-widest text-muted">
              Projects
            </p>
            <div className="max-h-64 overflow-y-auto py-1">
              {failed ? <p role="alert" className="p-3 text-xs">Could not load projects. Reopen to retry.</p> : projects.length === 0 && (
                <p className="px-3 py-2 text-[12px] text-muted">Loading…</p>
              )}
              {projects.map((p) => (
                <button
                  key={p.id}
                  onClick={() => switchTo(p.id)}
                  className={`flex w-full items-center justify-between px-3 py-2 text-left text-sm hover:bg-hover ${
                    p.id === project?.id ? "text-accent" : "text-foreground"
                  }`}
                >
                  <span className="truncate">{p.name}</span>
                  <span className="ml-2 flex shrink-0 items-center gap-1">
                    {p.jira_project_key && (
                      <span className="rounded bg-surface px-1.5 py-0.5 text-[10px] text-ink">
                        {p.jira_project_key}
                      </span>
                    )}
                    {p.id === project?.id && <span className="text-accent">✓</span>}
                  </span>
                </button>
              ))}
            </div>
            <div className="border-t border-line">
              {createError && <p role="alert" className="px-3 pt-2 text-xs text-danger">{createError}</p>}
              {draft !== null ? (
                <form onSubmit={newProject} className="space-y-2 p-3">
                  <label className="block text-xs font-medium">
                    Project name
                    <input autoFocus required value={draft} disabled={busy}
                      onChange={e => setDraft(e.target.value)}
                      className="mt-1 w-full rounded-md border border-line-strong bg-surface px-2 py-2 text-sm text-foreground" />
                  </label>
                  <div className="flex justify-end gap-3 text-sm">
                    <button type="button" disabled={busy} onClick={() => { setDraft(null); setCreateError(""); }}>Cancel</button>
                    <button type="submit" disabled={busy || !draft.trim()}
                      className="rounded-md bg-accent px-3 py-1.5 text-accent-ink disabled:opacity-50">
                      {busy ? "Creating…" : "Create"}
                    </button>
                  </div>
                </form>
              ) : (
              <button
                onClick={() => { setCreateError(""); setDraft(""); }}
                disabled={busy}
                className="block w-full px-3 py-2 text-left text-sm text-ink hover:bg-hover disabled:opacity-50"
              >
                + New project
              </button>
              )}
              <button
                onClick={loadSample}
                disabled={busy}
                className="block w-full px-3 py-2 text-left text-sm text-ink hover:bg-hover disabled:opacity-50"
              >
                ✦ Load NimbusPay sample
              </button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
