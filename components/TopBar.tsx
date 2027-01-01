"use client";

import Chevron from "@/components/Chevron";
import Link from "next/link";
import { useState } from "react";
import { useSession } from "./SessionProvider";
import RequestsBadge from "./RequestsBadge";
import ProjectSwitcher from "./ProjectSwitcher";
import SignOut from "./SignOut";
import ThemePicker from "./ThemePicker";

export default function TopBar() {
  const { team, member, project, isOwner, demo, setSession, admin, waiting, sample } = useSession();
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
        {sample && <span className="workspace-role">Sample</span>}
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
        {waiting > 0 && <Link href="/admin" className="requests-badge" aria-label={`${waiting} waiting for your answer`}>{waiting}<span className="hidden sm:inline">&nbsp;waiting for you</span></Link>}
        {isOwner && !demo && <RequestsBadge />}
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
            <Chevron open={menu} />
          </button>

          {menu && (
            <>
              <div className="fixed inset-0 z-10" onClick={() => setMenu(false)} />
              <div className="menu menu-account right-0 top-12">
                <div className="menu-head">
                  <p className="text-sm font-medium text-foreground">{member?.name}</p>
                  <p className="text-xs text-muted">{demo ? team?.name : member?.email}</p>
                  {(member?.job ?? member?.role) && <p className="text-xs text-muted">{member?.job ?? member?.role}</p>}
                </div>
                {admin && <Link href="/admin" className="menu-item" onClick={() => setMenu(false)}>Who can use Tacit</Link>}
                {demo && <button
                  onClick={() => {
                    setMenu(false);
                    setSession({ memberId: null });
                  }}
                  className="menu-item"
                >
                  Switch member
                </button>}
                <button
                  onClick={() => {
                    setMenu(false);
                    setSession({ projectId: null });
                  }}
                  className="menu-item"
                >
                  Switch project
                </button>
                <Link href="/about" className="menu-item" onClick={() => setMenu(false)}>About Tacit</Link>
                <SignOut className="menu-item text-danger" />
              </div>
            </>
          )}
        </div>
      </div>
    </header>
  );
}
