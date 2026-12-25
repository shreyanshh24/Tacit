"use client";

import { useState } from "react";
import { useSession } from "./SessionProvider";
import ProjectSwitcher from "./ProjectSwitcher";
import ThemePicker from "./ThemePicker";

export default function TopBar() {
  const { team, member, project, isOwner, demo, setSession, logout } = useSession();
  const [menu, setMenu] = useState(false);

  const initials = (member?.name ?? "?")
    .split(" ")
    .map((p) => p[0])
    .slice(0, 2)
    .join("")
    .toUpperCase();

  return (
    <header className="workspace-topbar">
      <div className="flex min-w-0 items-center gap-2.5 text-sm">
        <span className="hidden max-w-40 truncate text-muted sm:block">{team?.name}</span>
        <span aria-hidden="true" className="hidden text-line-strong sm:block">/</span>
        <ProjectSwitcher />
        {isOwner && (
          <span className="workspace-role hidden sm:inline">
            Owner
          </span>
        )}
        {project?.jira_project_key && (
          <span className="workspace-role hidden font-mono md:inline">
            {project.jira_project_key}
          </span>
        )}
      </div>

      <div className="flex shrink-0 items-center gap-2">
        <ThemePicker />
        <div className="relative">
          <button
            onClick={() => setMenu((m) => !m)}
            aria-label={`${member?.name ?? "Member"} account`}
            aria-expanded={menu}
            className="workspace-account"
          >
            <span className="workspace-avatar">
              {initials}
            </span>
            <span className="hidden max-w-32 truncate text-sm text-foreground sm:inline">{member?.name}</span>
            <span className={`text-muted transition-transform ${menu ? "rotate-180" : ""}`}>⌄</span>
          </button>

          {menu && (
            <>
              <div className="fixed inset-0 z-10" onClick={() => setMenu(false)} />
              <div className="absolute right-0 top-11 z-20 w-52 overflow-hidden rounded-xl border border-line-strong bg-surface shadow-2xl">
                <div className="border-b border-line px-4 py-3">
                  <p className="text-sm font-medium text-foreground">{member?.name}</p>
                  <p className="text-[11px] text-muted">
                    {member?.role ? `${member.role} · ` : ""}
                    {demo ? team?.name : member?.email}
                  </p>
                </div>
                {demo && <button
                  onClick={() => {
                    setMenu(false);
                    setSession({ memberId: null });
                  }}
                  className="block w-full px-4 py-2.5 text-left text-sm text-ink hover:bg-hover"
                >
                  Switch member
                </button>}
                <button
                  onClick={() => {
                    setMenu(false);
                    setSession({ projectId: null });
                  }}
                  className="block w-full px-4 py-2.5 text-left text-sm text-ink hover:bg-hover"
                >
                  Switch project
                </button>
                <button
                  onClick={() => {
                    setMenu(false);
                    logout();
                  }}
                  className="block w-full border-t border-line px-4 py-2.5 text-left text-sm text-danger hover:bg-danger/12"
                >
                  Log out
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    </header>
  );
}
