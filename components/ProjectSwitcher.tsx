"use client";

import Chevron from "@/components/Chevron";
import { useEffect, useState } from "react";
import { createsProjects } from "@/lib/projectAccess";
import { useSession } from "./SessionProvider";

interface ProjectLite {
  id: number;
  name: string;
  jira_project_key: string | null;
}

export default function ProjectSwitcher() {
  const { project, member, setSession, demo, hosted, access } = useSession();
  const mayCreate = demo || (access === "accepted" && createsProjects(member?.job));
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
        <Chevron open={open} />
      </button>

      {open && (
        <>
          <div className="fixed inset-0 z-10" onClick={() => setOpen(false)} />
          <div className="menu left-0 top-10 w-72">
            <p className="px-3 pb-1 pt-2 text-xs text-muted">
              Projects
            </p>
            <div className="max-h-64 overflow-y-auto py-1">
              {failed ? <p role="alert" className="p-3 text-xs">Could not load projects. Reopen to retry.</p> : projects.length === 0 && (
                <p className="px-3 py-2 text-xs text-muted">Loading…</p>
              )}
              {projects.map((p) => (
                <button
                  key={p.id}
                  onClick={() => switchTo(p.id)}
                  aria-current={p.id === project?.id ? "true" : undefined}
                  className="menu-item"
                >
                  <span className="truncate">{p.name}</span>
                  <span className="ml-2 flex shrink-0 items-center gap-1">
                    {p.jira_project_key && (
                      <span className="rounded bg-surface px-1.5 py-0.5 text-xs text-ink">
                        {p.jira_project_key}
                      </span>
                    )}
                    {p.id === project?.id && <span aria-hidden="true">✓</span>}
                  </span>
                </button>
              ))}
            </div>
            <div className="mt-1 border-t border-line pt-1">
              {createError && <p role="alert" className="px-3 pt-2 text-xs text-danger">{createError}</p>}
              {draft !== null ? (
                <form onSubmit={newProject} className="space-y-2 p-3">
                  <label className="block text-xs font-medium">
                    Project name
                    <input autoFocus required value={draft} disabled={busy}
                      onChange={e => setDraft(e.target.value)}
                      className="field mt-1" />
                  </label>
                  <div className="flex justify-end gap-3 text-sm">
                    <button type="button" disabled={busy} onClick={() => { setDraft(null); setCreateError(""); }}>Cancel</button>
                    <button type="submit" disabled={busy || !draft.trim()}
                      className="button-main">
                      {busy ? "Creating…" : "Create"}
                    </button>
                  </div>
                </form>
              ) : mayCreate && (
              <button
                onClick={() => { setCreateError(""); setDraft(""); }}
                disabled={busy}
                className="menu-item"
              >
                New project
              </button>
              )}
              {!demo && <button onClick={() => { setOpen(false); void setSession({ projectId: null }); }} disabled={busy} className="menu-item">
                Join a project
              </button>}
              {/* The public site opens its shared sample from the project screen. */}
              {!hosted && <button
                onClick={loadSample}
                disabled={busy}
                className="menu-item"
              >
                Load the NimbusPay sample
              </button>}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
