"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
} from "react";

export interface Team {
  id: number;
  name: string;
}
export interface Member {
  id: number;
  team_id: number;
  name: string;
  email: string | null;
  role: string | null;
  job?: string | null;
}
export interface Project {
  id: number;
  team_id: number;
  name: string;
  owner_member_id: number | null;
  jira_project_key: string | null;
}

interface Hydrated {
  demo: boolean;
  /** Running on a public site, where only some agents can run. */
  hosted: boolean;
  team: Team | null;
  member: Member | null;
  project: Project | null;
}

interface SessionContextValue extends Hydrated {
  loading: boolean;
  isOwner: boolean;
  refresh: () => Promise<void>;
  setSession: (patch: {
    teamId?: number | null;
    memberId?: number | null;
    projectId?: number | null;
  }) => Promise<Hydrated>;
  logout: () => Promise<void>;
}

const SessionContext = createContext<SessionContextValue | null>(null);

export function useSession(): SessionContextValue {
  const ctx = useContext(SessionContext);
  if (!ctx) throw new Error("useSession must be used within SessionProvider");
  return ctx;
}

export function SessionProvider({ children }: { children: React.ReactNode }) {
  const [state, setState] = useState<Hydrated>({ team: null, member: null, project: null, demo: false, hosted: false });
  const [loading, setLoading] = useState(true);

  const refresh = useCallback((signal?: AbortSignal) => {
    return fetch("/api/session", { signal })
      .then(res => res.json())
      .then(({ team, member, project, demo, hosted }) => {
        if (!signal?.aborted) setState({ team, member, project, demo, hosted });
      })
      .catch(() => {
        if (!signal?.aborted) setState({ team: null, member: null, project: null, demo: false, hosted: false });
      })
      .finally(() => {
        if (!signal?.aborted) setLoading(false);
      });
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void refresh(controller.signal);
    return () => controller.abort();
  }, [refresh]);

  const setSession = useCallback(
    async (patch: { teamId?: number | null; memberId?: number | null; projectId?: number | null }) => {
      const res = await fetch("/api/session", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      });
      const data = await res.json();
      if (!res.ok) {
        await refresh();
        throw new Error(data.error || "Session expired.");
      }
      const hydrated: Hydrated = { demo: data.demo, hosted: data.hosted, team: data.team, member: data.member, project: data.project };
      // The next project's Chat mounts immediately and reads its link from the URL.
      if (state.project && state.project.id !== hydrated.project?.id && window.location.pathname === "/"
          && new URLSearchParams(window.location.search).has("conversation")) {
        window.history.replaceState(null, "", "/");
      }
      setState(hydrated);
      return hydrated;
    },
    [refresh, state.project]
  );

  const logout = useCallback(async () => {
    const res = await fetch("/api/session", { method: "DELETE", signal: AbortSignal.timeout(30_000) }).catch(() => null);
    if (!res?.ok) throw new Error("Could not sign you out. Check your connection and try again.");
    window.location.replace("/");
  }, []);

  const isOwner =
    !!state.project && !!state.member && state.project.owner_member_id === state.member.id;

  return (
    <SessionContext.Provider
      key={`${state.member?.id ?? "guest"}:${state.project?.id ?? "none"}`}
      value={{ ...state, loading, isOwner, refresh, setSession, logout }}
    >
      {children}
    </SessionContext.Provider>
  );
}
