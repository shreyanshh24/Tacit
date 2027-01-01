"use client";

import { useCallback, useEffect, useState } from "react";
import AskAccess from "./AskAccess";
import { useSession, type Project } from "./SessionProvider";

const WISH = "tacit-wants-access";
/** "Get access" means they want their own project, so that form opens first after Google. */
export function rememberWish() { try { sessionStorage.setItem(WISH, "1"); } catch {} }
function wished() { try { return sessionStorage.getItem(WISH) === "1"; } catch { return false; } }

interface Inbox {
  invites: { projectId: number; project: string; from: string }[];
  requests: { projectId: number; project: string; status: "pending" | "declined" }[];
}

async function call(url: string, method: string, body?: unknown) {
  const response = await fetch(url, body === undefined ? { method } : {
    method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  const data = await response.json().catch(() => null);
  if (!response.ok) throw new Error(data?.error || "Something went wrong. Try again.");
  return data;
}

/** Everything a signed-in person can do before a project is open. */
export default function OpenProject() {
  const { member, setSession, refresh, hosted, access } = useSession();
  const [sample, setSample] = useState(false);
  const [projects, setProjects] = useState<Project[] | null>(null);
  const [inbox, setInbox] = useState<Inbox>({ invites: [], requests: [] });
  const [way, setWay] = useState<"join" | "create" | null>(null);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    const [mine, waiting] = await Promise.all([call("/api/projects", "GET"), call("/api/join", "GET")]);
    setProjects(mine.projects);
    setSample(!!mine.sample);
    setInbox(waiting);
  }, []);
  const pending = inbox.requests.some(r => r.status === "pending");
  useEffect(() => {
    let live = true;
    const run = () => load().catch(e => { if (live) setError((e as Error).message); });
    void run();
    // While someone waits for an answer, the project appears here by itself.
    const timer = pending ? setInterval(run, 8000) : undefined;
    return () => { live = false; clearInterval(timer); };
  }, [load, pending]);

  const leads = member?.job === "Project Manager" || member?.job === "Founder";
  const shown = way ?? (projects?.length === 0 && !inbox.invites.length && !pending ? (leads || access === "pending" || wished() ? "create" : "join") : null);

  async function act(key: string, work: () => Promise<unknown>) {
    if (busy) return;
    setBusy(key);
    setError("");
    try { await work(); } catch (e) { setError((e as Error).message); } finally { setBusy(""); }
  }
  const open = (id: number) => act("open" + id, () => setSession({ projectId: id }));
  const answer = (projectId: number, action: "accept" | "decline" | "withdraw") => act(action + projectId, async () => {
    await call("/api/join", "PATCH", { projectId, action });
    if (action === "accept") await setSession({ projectId });
    else await load();
  });
  function submit(event: React.FormEvent) {
    event.preventDefault();
    const value = text.trim();
    if (!value) return;
    void act("submit", async () => {
      if (shown === "create") {
        const { project } = await call("/api/projects", "POST", { name: value });
        await setSession({ projectId: project.id });
        return;
      }
      const result = await call("/api/join", "POST", { code: value });
      if (result.status === "joined") return void await setSession({ projectId: result.projectId });
      setText("");
      setWay(null);
      await load();
    });
  }

  return (
    <div className="space-y-7">
      {inbox.invites.map(invite => (
        <section key={invite.projectId} className="border-y border-line py-4">
          <p className="text-foreground"><b>{invite.from || "Someone"}</b> invited you to <b>{invite.project}</b></p>
          <div className="mt-3 flex gap-3">
            <button className="button-main" disabled={!!busy} onClick={() => answer(invite.projectId, "accept")}>Join</button>
            <button className="button-quiet" disabled={!!busy} onClick={() => answer(invite.projectId, "decline")}>No thanks</button>
          </div>
        </section>
      ))}

      {projects === null ? !error && <p role="status" className="text-muted">Loading…</p> : projects.length > 0 && (
        <ul className="border-t border-line" aria-label="Your projects">
          {projects.map(project => (
            <li key={project.id} className="border-b border-line">
              <button className="open-project" disabled={!!busy} onClick={() => open(project.id)}>
                <span className="truncate">{project.name}</span>
                <span className="shrink-0 text-xs text-muted">{project.owner_member_id === member?.id ? "Yours" : "Joined"}</span>
              </button>
            </li>
          ))}
        </ul>
      )}

      {inbox.requests.map(request => (
        <p key={request.projectId} className="flex items-baseline justify-between gap-4 text-sm text-ink">
          <span>{request.status === "pending"
            ? <>Waiting for the owner of <b>{request.project}</b> to let you in.</>
            : <>The owner of <b>{request.project}</b> did not accept your request.</>}</span>
          <button className="shrink-0 underline" disabled={!!busy} onClick={() => answer(request.projectId, "withdraw")}>
            {request.status === "pending" ? "Cancel" : "Dismiss"}
          </button>
        </p>
      ))}

      <section>
        <div role="group" aria-label="Start with" className="flex flex-wrap gap-2">
          <button type="button" className="choice" aria-pressed={shown === "join"} onClick={() => { setWay("join"); setText(""); setError(""); }}>Join a project</button>
          <button type="button" className="choice" aria-pressed={shown === "create"} onClick={() => { setWay("create"); setText(""); setError(""); }}>Create a project</button>
        </div>
        {shown === "create" && access !== "accepted" ? <div className="mt-5"><AskAccess /></div> : shown && (
          <form onSubmit={submit} className="mt-4">
            <label className="block text-xs text-muted">
              {shown === "join" ? "Project code, from the project's owner" : "Project name"}
              <input key={shown} className="field mt-1" value={text} onChange={e => setText(e.target.value)} autoComplete="off"
                placeholder={shown === "join" ? "TACIT-7K4M-Q2WX" : "Checkout"} />
            </label>
            <button className="button-main mt-3" disabled={!!busy || !text.trim()}>
              {busy === "submit" ? "One moment…" : shown === "join" ? "Ask to join" : "Create project"}
            </button>
          </form>
        )}
      </section>
      {error && <p role="alert" className="text-sm text-danger">{error}</p>}

      {access === "accepted" && (!hosted || sample) && <button className={hosted ? "button-quiet" : "text-xs text-muted underline"} disabled={!!busy} onClick={() => act("sample", async () => {
        await call("/api/projects/sample", "POST");
        await refresh();
      })}>{hosted ? busy === "sample" ? "Opening…" : "Look around the sample project"
        : busy === "sample" ? "Loading the sample. This takes a minute…" : "Just looking? Load the NimbusPay sample"}</button>}
    </div>
  );
}
