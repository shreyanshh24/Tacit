"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useSession } from "./SessionProvider";

const groups = [
  {
    label: "Workspace",
    links: [
      { href: "/", label: "Chat", icon: "M4 5h16v11H8l-4 3V5Zm4 4h8m-8 3h5" },
      { href: "/decisions", label: "Decisions", icon: "M6 3h9l4 4v14H6V3Zm9 0v5h4M9 12h7m-7 4h7" },
      { href: "/needs-review", label: "Needs Review", icon: "M4 5h16v14H4V5Zm4 7 3 3 5-6" },
      { href: "/activity", label: "Activity", icon: "M3 12h4l3-7 4 14 3-7h4" },
    ],
  },
  {
    label: "Tools",
    links: [
      { href: "/agents", label: "Agents", icon: "M5 8h14v11H5V8Zm7 0V4m-2 0h4M9 13h.01m6 0h.01" },
      { href: "/jira", label: "Jira", icon: "m12 3 9 9-9 9-9-9 9-9Zm0 5 4 4-4 4-4-4 4-4Z" },
      { href: "/settings", label: "Settings", icon: "M4 6h16M4 12h16M4 18h16M8 4v4m8 2v4m-6 2v4" },
    ],
  },
];

/** The sample has nothing to connect, review or manage. */
const SAMPLE_PAGES = ["/", "/decisions", "/agents"];

export function TacitMark() {
  return <span aria-hidden="true" className="tacit-mark"><i /><i /><i /></span>;
}

export default function Sidebar() {
  const pathname = usePathname();
  const { sample } = useSession();

  return (
    <aside className="workspace-sidebar">
      <Link href="/" className="workspace-brand" aria-label="Tacit home">
        <TacitMark />
        <span>Tacit</span>
      </Link>

      <nav aria-label="Workspace navigation" className="workspace-nav">
        {groups.map(({ label, links }) => (
          <div key={label} className="workspace-nav-group">
            <p className="workspace-nav-label">{label}</p>
            {links.filter(link => !sample || SAMPLE_PAGES.includes(link.href)).map(({ href, label, icon }) => {
              const active = href === "/" ? pathname === "/" : pathname === href || pathname.startsWith(href + "/");
              return (
                <Link key={href} href={href} aria-current={active ? "page" : undefined} className="workspace-nav-link">
                  <svg aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" fill="none">
                    <path d={icon} stroke="currentColor" strokeWidth="1.55" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                  <span>{label}</span>
                </Link>
              );
            })}
          </div>
        ))}
      </nav>
    </aside>
  );
}
