"use client";

import StoneSlot from "@/components/StoneSlot";
import { useEffect, useState } from "react";
import ConnectJira from "@/components/ConnectJira";
import { useSession } from "@/components/SessionProvider";

interface ConnStatus {
  connected: boolean;
  jira_base_url: string | null;
  jira_email: string | null;
  jira_project_key: string | null;
}

export default function JiraPage() {
  const { project } = useSession();
  const [status, setStatus] = useState<ConnStatus | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/projects/jira-connect", { signal: controller.signal })
      .then(async response => {
        if (!response.ok) throw new Error();
        const data = await response.json();
        if (typeof data.connected !== "boolean") throw new Error();
        if (!controller.signal.aborted) {
          setStatus(data);
          setFailed(false);
        }
      }).catch(() => {
        if (!controller.signal.aborted) {
          setStatus(null);
          setFailed(true);
        }
      });
    return () => controller.abort();
  }, [project?.id]);

  return (
    <div className="page">
      <StoneSlot className="stone-jira" />
      <h1 className="archive-heading">Jira</h1>
      <p className="page-lede">
        Manage the Jira connection for{" "}
        <span className="text-ink">{project?.name ?? "this project"}</span>. Credentials are
        stored per project — each project has its own isolated connection and memory.
      </p>

      <div className="mt-8 mb-6 border-y border-line py-5">
        <div className="flex items-center gap-2">
          <span
            className={`h-2 w-2 rounded-full ${
              status?.connected ? "bg-success" : "bg-line-strong"
            }`}
          />
          <span className="text-sm text-foreground">
            {failed ? <span role="alert">Could not load Jira status. Reload to try again.</span> :
              !status ? "Checking connection…" : status.connected ? "Connected" : "Not connected"}
          </span>
          {status?.jira_project_key && (
            <span className="rounded bg-surface px-2 py-0.5 text-xs text-ink">
              key: {status.jira_project_key}
            </span>
          )}
        </div>
        {status?.jira_base_url && (
          <p className="mt-2 text-xs text-muted">
            {[status.jira_base_url, status.jira_email].filter(Boolean).join(" · ")}
          </p>
        )}
      </div>

      <ConnectJira defaultOpen />

      <p className="mt-4 text-xs text-muted">
        Tip: switch projects from the top bar (e.g. NimbusPay ↔ CRM360). Each project&apos;s Jira
        connection and imported issues are completely separate.
      </p>
    </div>
  );
}
