"use client";

import Chevron from "@/components/Chevron";
import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import Prose from "@/components/Prose";
import { ago, dayName, parseDate } from "@/lib/dates";
import { decidedAt, decidedBy, type Versioned } from "@/lib/decisionGroups";
import StoneSlot from "@/components/StoneSlot";
import { useSession } from "@/components/SessionProvider";

interface Tag {
  member_id: number;
  member_name: string | null;
  member_role: string | null;
}
interface TeamMember {
  id: number;
  name: string;
  role: string | null;
}
interface Activity {
  id: number;
  type: string;
  title: string | null;
  detail: string | null;
  ref: string | null;
  member_name: string | null;
  comment_count: number;
  created_at: string;
  tags: Tag[];
}

interface Comment {
  id: number;
  body: string;
  member_name: string | null;
  created_at: string;
}

type Kind = "decision" | "note" | "plan";
interface Entry { key: string; kind: Kind; at: string; who: string | null; decision?: Versioned; before?: Versioned; activity?: Activity }

const VERB: Record<string, string> = {
  capture: "saved a note", jira_import: "imported from Jira", assumptions: "checked a plan for assumptions", foresight: "ran a pre-mortem",
};

/** Decisions first of all. Notes, imports and plans add context. Questions never appear here. */
function buildFeed(decisions: Versioned[], activities: Activity[]): Entry[] {
  const byId = new Map(decisions.map(d => [d.id, d]));
  return [
    ...decisions.map(d => ({ key: "d" + d.id, kind: "decision" as const, at: decidedAt(d), who: decidedBy(d), decision: d,
      before: d.replaces == null ? undefined : byId.get(d.replaces) })),
    ...activities.filter(a => a.type !== "memory").map(a => ({ key: "a" + a.id, kind: a.type === "capture" || a.type === "jira_import" ? "note" as const : "plan" as const,
      at: a.created_at, who: a.member_name, activity: a })),
  ].sort((a, b) => (parseDate(b.at)?.getTime() ?? 0) - (parseDate(a.at)?.getTime() ?? 0));
}

const VIEWS: { kind: Kind | "all"; label: string }[] = [
  { kind: "decision", label: "Decisions" }, { kind: "note", label: "Notes and imports" }, { kind: "plan", label: "Plans" }, { kind: "all", label: "Everything" },
];

export default function ActivityPage() {
  const { team } = useSession();
  const [activities, setActivities] = useState<Activity[] | null>(null);
  const [decisions, setDecisions] = useState<Versioned[] | null>(null);
  const [teamMembers, setTeamMembers] = useState<TeamMember[]>([]);
  const [view, setView] = useState<Kind | "all">("decision");
  const [person, setPerson] = useState("");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    const get = async (url: string, key: string) => {
      const response = await fetch(url, { signal: controller.signal });
      const data = await response.json();
      if (!response.ok || !Array.isArray(data[key])) throw new Error(data.error || "Failed to load activity");
      return data[key];
    };
    const fail = (e: Error) => { if (!controller.signal.aborted) setError(String(e.message ?? e)); };
    get("/api/activities", "activities").then(rows => { if (!controller.signal.aborted) setActivities(rows); }).catch(fail);
    get("/api/decisions", "decisions").then(rows => { if (!controller.signal.aborted) setDecisions(rows); }).catch(fail);
    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (!team) return;
    fetch(`/api/teams/${team.id}/members`)
      .then((r) => r.json())
      .then((d) => setTeamMembers(d.members ?? []))
      .catch(() => {});
  }, [team]);

  const feed = useMemo(() => buildFeed(decisions ?? [], activities ?? []), [decisions, activities]);
  const people = [...new Set(feed.map(e => e.who).filter((who): who is string => !!who))].sort();
  const shown = feed.filter(e => (view === "all" || e.kind === view) && (!person || e.who === person));
  const days: { name: string; entries: Entry[] }[] = [];
  for (const entry of shown) {
    const name = dayName(entry.at);
    if (days.at(-1)?.name === name) days.at(-1)!.entries.push(entry); else days.push({ name, entries: [entry] });
  }

  return (
    <div className="page">
      <StoneSlot className="stone-activity" />
      <header className="mb-8">
        <h1 className="archive-heading">Activity</h1>
        <p className="page-lede">What your team decided, changed and saved, day by day.</p>
      </header>

      {error && <p role="alert" className="mb-4 text-danger">{error}</p>}
      <div className="find-bar">
        <div role="group" aria-label="Show" className="flex flex-wrap gap-2">
          {VIEWS.map(v => <button key={v.kind} type="button" aria-pressed={view === v.kind} className="choice" onClick={() => setView(v.kind)}>{v.label}</button>)}
        </div>
        {people.length > 1 && (
          <select aria-label="Person" className="field field-short" value={person} onChange={e => setPerson(e.target.value)}>
            <option value="">Everyone</option>
            {people.map(name => <option key={name}>{name}</option>)}
          </select>
        )}
      </div>

      {!error && (!activities || !decisions) ? <p role="status" className="py-6 text-muted">Loading…</p>
        : !error && !shown.length && <p className="py-6 text-ink">{feed.length ? "Nothing here with these filters."
          : "Nothing yet. Tell Chat about a decision or save a note and it will show up here."}</p>}

      {days.map(day => (
        <section key={day.name} className="day">
          <h2>{day.name}</h2>
          <div>
            {day.entries.map(entry => entry.activity
              ? <ActivityCard key={entry.key} activity={entry.activity} teamMembers={teamMembers} />
              : <DecisionCard key={entry.key} entry={entry} />)}
          </div>
        </section>
      ))}
    </div>
  );
}

const initials = (name: string | null) => (name ?? "?").split(" ").map(p => p[0]).slice(0, 2).join("").toUpperCase();

function DecisionCard({ entry: { decision: d, before, who } }: { entry: Entry }) {
  if (!d) return null;
  return (
    <article className="day-row">
      <span className="person" aria-hidden="true">{who ? initials(who) : "–"}</span>
      <div className="min-w-0">
        <p className="text-xs text-muted">
          {who ? <><b className="text-foreground">{who}</b> {before ? "changed a decision" : d.savedByName ? "saved a decision" : "decided"}</>
            : <>Found in {d.source_ids?.[0] ?? "your documents"}</>}
        </p>
        <h3 className="day-title"><Link href={"/decisions?decision=" + d.id}>{d.title ?? "Untitled decision"}</Link></h3>
        {before?.decision && <p className="day-before"><span className="sr-only">Before: </span><Prose>{before.decision}</Prose></p>}
        {d.decision && d.decision !== d.title && <p className="text-foreground">{before && <span className="sr-only">Now: </span>}<Prose>{d.decision}</Prose></p>}
        {d.changeReason && <p className="mt-1 text-xs text-muted">Why: {d.changeReason}</p>}
      </div>
    </article>
  );
}

function ActivityCard({
  activity,
  teamMembers,
}: {
  activity: Activity;
  teamMembers: TeamMember[];
}) {
  const { member } = useSession();
  const [open, setOpen] = useState(false);
  const [comments, setComments] = useState<Comment[] | null>(null);
  const [count, setCount] = useState(activity.comment_count);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [tags, setTags] = useState<Tag[]>(activity.tags ?? []);
  const [tagOpen, setTagOpen] = useState(false);

  async function toggleTag(m: TeamMember) {
    const tagged = tags.some((t) => t.member_id === m.id);
    const res = await fetch(`/api/activities/${activity.id}/tags`, {
      method: tagged ? "DELETE" : "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ memberId: m.id }),
    });
    const data = await res.json();
    if (data.tags) setTags(data.tags);
  }


  const loadComments = useCallback(async () => {
    const res = await fetch(`/api/activities/${activity.id}/comments`);
    const data = await res.json();
    setComments(data.comments ?? []);
  }, [activity.id]);

  async function toggle() {
    const next = !open;
    setOpen(next);
    if (next && comments === null) await loadComments();
  }

  async function submit() {
    if (!draft.trim() || busy) return;
    setBusy(true);
    try {
      const res = await fetch(`/api/activities/${activity.id}/comments`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ body: draft.trim() }),
      });
      const data = await res.json();
      if (res.ok && data.comment) {
        setComments((c) => [...(c ?? []), data.comment]);
        setCount((n) => n + 1);
        setDraft("");
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <article className="day-row">
        <span className="person" aria-hidden="true">
          {initials(activity.member_name)}
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-xs text-muted">
            <b className="text-foreground">{activity.member_name ?? "Someone"}</b> {VERB[activity.type] ?? activity.type} · {ago(activity.created_at)}
          </p>
          {activity.title && (
            <p className="mt-1 text-lg text-foreground">{activity.title.replace(/^Captured context: /, "")}</p>
          )}
          {activity.detail && activity.detail !== "No Jira ticket linked" && (
            <p className="mt-0.5 text-sm text-muted">{activity.detail}</p>
          )}

          <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
            {tags.map((t) => (
              <span
                key={t.member_id}
                className="rounded-full bg-accent-soft px-2 py-0.5 text-xs text-accent"
              >
                @{t.member_name}
                {t.member_role ? ` · ${t.member_role}` : ""}
              </span>
            ))}
            <div className="relative">
              <button
                onClick={() => setTagOpen((o) => !o)}
                className="rounded-full border border-line-strong px-2 py-0.5 text-xs text-ink hover:border-accent-line hover:text-accent"
              >
                Tag someone
              </button>
              {tagOpen && (
                <>
                  <div className="fixed inset-0 z-10" onClick={() => setTagOpen(false)} />
                  <div className="menu left-0 top-9 max-h-56 w-56 overflow-y-auto">
                    {teamMembers.length === 0 && (
                      <p className="px-2 py-1.5 text-xs text-muted">No members</p>
                    )}
                    {teamMembers.map((m) => {
                      const on = tags.some((t) => t.member_id === m.id);
                      return (
                        <button
                          key={m.id}
                          onClick={() => toggleTag(m)}
                          className="menu-item"
                        >
                          <span>
                            {m.name}{" "}
                            <span className="text-xs text-muted">{m.role}</span>
                          </span>
                          {on && <span className="text-accent">✓</span>}
                        </button>
                      );
                    })}
                  </div>
                </>
              )}
            </div>
          </div>

          <button
            onClick={toggle}
            className="mt-2.5 flex items-center gap-1.5 text-xs text-muted hover:text-accent"
          >
            {count > 0 ? `${count} comment${count === 1 ? "" : "s"}` : "Add a comment"}
            <Chevron open={open} />
          </button>

          {open && (
            <div className="mt-3 space-y-3 border-t border-line pt-3">
              {comments?.map((c) => (
                <div key={c.id} className="flex gap-2.5">
                  <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-accent-soft text-xs font-bold text-accent">
                    {initials(c.member_name)}
                  </span>
                  <div>
                    <p className="text-sm">
                      <span className="font-medium text-foreground">{c.member_name ?? "Unknown"}</span>{" "}
                      <span className="text-xs text-muted">{ago(c.created_at)}</span>
                    </p>
                    <p className="text-sm text-ink">{c.body}</p>
                  </div>
                </div>
              ))}

              <div className="flex gap-2">
                <input
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && submit()}
                  placeholder={`Comment as ${member?.name ?? "you"}…`}
                  className="field flex-1"
                />
                <button
                  onClick={submit}
                  disabled={!draft.trim() || busy}
                  className="button-main"
                >
                  Post
                </button>
              </div>
            </div>
          )}
        </div>
    </article>
  );
}
