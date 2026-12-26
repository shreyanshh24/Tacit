"use client";

import { useCallback, useEffect, useId, useState } from "react";
import { useSession } from "./SessionProvider";

interface ConnStatus {
  connected: boolean;
  isOwner: boolean;
  jira_base_url: string | null;
  jira_email: string | null;
  jira_project_key: string | null;
}

export default function ConnectJira({ defaultOpen = false }: { defaultOpen?: boolean }) {
  const { isOwner, project, refresh } = useSession();
  const [open, setOpen] = useState(defaultOpen);
  const [status, setStatus] = useState<ConnStatus | null>(null);

  // connection form
  const [baseUrl, setBaseUrl] = useState("");
  const [email, setEmail] = useState("");
  const [token, setToken] = useState("");
  const [projectKey, setProjectKey] = useState("");
  const [connecting, setConnecting] = useState(false);
  const [connectMsg, setConnectMsg] = useState<string | null>(null);

  // import
  const [importing, setImporting] = useState(false);
  const [importMsg, setImportMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [deletedKeys, setDeletedKeys] = useState("");
  const deletionHelpId = useId();

  async function loadStatus(signal?: AbortSignal): Promise<ConnStatus> {
    const res = await fetch("/api/projects/jira-connect", { signal });
    const data = await res.json();
    if (!res.ok || typeof data.connected !== "boolean") throw new Error("Jira settings unavailable");
    return data;
  }

  const showStatus = useCallback((data: ConnStatus) => {
    setStatus(data);
    if (data.jira_base_url) setBaseUrl(data.jira_base_url);
    if (data.jira_email) setEmail(data.jira_email);
    if (data.jira_project_key) setProjectKey(data.jira_project_key);
  }, []);

  useEffect(() => {
    if (!open || status) return;
    const controller = new AbortController();
    loadStatus(controller.signal).then(data => {
      if (!controller.signal.aborted) showStatus(data);
    }).catch(() => {
      if (!controller.signal.aborted) setConnectMsg("Jira settings unavailable. Reload to try again.");
    });
    return () => controller.abort();
  }, [open, status, showStatus]);

  async function connect() {
    if (connecting) return;
    setConnecting(true);
    setConnectMsg(null);
    try {
      const res = await fetch("/api/projects/jira-connect", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ baseUrl, email, token, projectKey }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `Failed (${res.status})`);
      setConnectMsg(
        data.validatedIssueCount != null
          ? `✓ Connected — verified ${data.validatedIssueCount} issue(s) in ${data.jira_project_key}.`
          : "✓ Connection saved."
      );
      setToken("");
      showStatus(await loadStatus());
      refresh();
    } catch (e) {
      setConnectMsg(`✕ ${String((e as Error).message ?? e)}`);
    } finally {
      setConnecting(false);
    }
  }

  async function runImport() {
    const key = projectKey.trim();
    if (!key || importing) return;
    setImporting(true);
    setImportMsg(null);
    try {
      const res = await fetch("/api/ingest-jira", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          projectKey: key,
          confirmedDeletedIssueKeys: deletedKeys.split(/[\s,]+/).filter(Boolean),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `Failed (${res.status})`);
      setImportMsg({
        ok: true,
        text: `Imported ${data.documentsInserted} issue(s) from ${data.projectKey}.` +
          (data.documentsRetired ? ` Removed ${data.documentsRetired} confirmed deleted issue(s) from search.` : ""),
      });
      setDeletedKeys("");
      refresh();
    } catch (e) {
      setImportMsg({ ok: false, text: String((e as Error).message ?? e) });
    } finally {
      setImporting(false);
    }
  }

  return (
    <div className="mt-5 rounded-xl border border-line bg-surface">
      <button
        onClick={() => setOpen((o) => !o)}
        className="flex w-full items-center justify-between px-4 py-3 text-left"
      >
        <span className="flex flex-wrap items-center gap-2.5">
          <JiraGlyph />
          <span className="text-sm font-medium text-foreground">Connect Jira</span>
          {project?.jira_project_key && (
            <span className="rounded-full bg-surface px-2 py-0.5 text-[10px] text-ink">
              linked: {project.jira_project_key}
            </span>
          )}
        </span>
        <span className={`text-muted transition-transform ${open ? "rotate-180" : ""}`}>⌄</span>
      </button>

      {open && (
        <div className="space-y-4 border-t border-line px-4 py-4">
          {!isOwner ? (
            <p className="rounded-lg border border-line bg-surface px-3 py-2.5 text-[13px] text-muted">
              Only the project owner can connect Jira for{" "}
              <span className="text-ink">{project?.name}</span>. Ask the owner, or open a
              project you own.
            </p>
          ) : (
            <>
              {/* Connection form */}
              <div>
                <p className="mb-2 text-[12px] font-medium uppercase tracking-widest text-muted">
                  Jira connection {status?.connected && <span className="text-success">· connected</span>}
                </p>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <input
                    value={baseUrl}
                    onChange={(e) => setBaseUrl(e.target.value)}
                    placeholder="https://your-team.atlassian.net"
                    className="rounded-lg border border-line-strong bg-surface px-3 py-2 text-sm text-foreground placeholder:text-muted focus:border-accent"
                  />
                  <input
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="you@company.com"
                    className="rounded-lg border border-line-strong bg-surface px-3 py-2 text-sm text-foreground placeholder:text-muted focus:border-accent"
                  />
                  <input
                    value={token}
                    onChange={(e) => setToken(e.target.value)}
                    type="password"
                    placeholder={status?.connected ? "API token (saved — re-enter to change)" : "API token"}
                    className="rounded-lg border border-line-strong bg-surface px-3 py-2 text-sm text-foreground placeholder:text-muted focus:border-accent"
                  />
                  <input
                    value={projectKey}
                    onChange={(e) => setProjectKey(e.target.value.toUpperCase())}
                    placeholder="Project key (e.g. TACIT)"
                    className="rounded-lg border border-line-strong bg-surface px-3 py-2 text-sm uppercase text-foreground placeholder:normal-case placeholder:text-muted focus:border-accent"
                  />
                </div>
                <div className="mt-2 flex items-center gap-3">
                  <button
                    onClick={connect}
                    disabled={connecting || !baseUrl || !email || !token}
                    className="rounded-lg bg-accent px-4 py-2 text-sm font-semibold text-accent-ink transition-opacity enabled:hover:bg-accent-hover disabled:opacity-40"
                  >
                    {connecting ? "Connecting…" : status?.connected ? "Update connection" : "Connect"}
                  </button>
                  <span className="text-[11px] text-muted">
                    Token from id.atlassian.com/manage-profile/security/api-tokens
                  </span>
                </div>
                {connectMsg && (
                  <p className="mt-2 text-[12px] text-ink">{connectMsg}</p>
                )}
              </div>

              {/* Import — pulls the tickets into memory using the key above */}
              <div className="border-t border-line pt-3">
                <p className="mb-2 text-[12px] font-medium uppercase tracking-widest text-muted">
                  Import issues into memory
                </p>
                <details className="mb-3 text-xs text-ink">
                  <summary className="cursor-pointer text-ink">Confirm deleted Jira tickets</summary>
                  <label className="mt-2 block text-ink">
                    Deleted issue keys
                    <textarea
                      value={deletedKeys}
                      onChange={(event) => setDeletedKeys(event.target.value)}
                      aria-describedby={deletionHelpId}
                      rows={2}
                      className="mt-1 w-full rounded-lg border border-line-strong bg-surface px-3 py-2 text-foreground"
                    />
                  </label>
                  <p id={deletionHelpId} className="mt-1">
                    Enter keys you&apos;ve verified were deleted in Jira, separated by spaces or commas. The next import removes them from search and keeps copies cited by decisions.
                  </p>
                </details>
                <div className="flex items-center gap-3">
                  <button
                    onClick={runImport}
                    disabled={importing || !projectKey.trim()}
                    className="rounded-lg bg-accent px-4 py-2 text-sm font-semibold text-accent-ink transition-opacity enabled:hover:bg-accent-hover disabled:opacity-40"
                  >
                    {importing ? "Importing…" : projectKey.trim() ? `Import ${projectKey.trim()}` : "Import"}
                  </button>
                  <span className="text-[11px] text-muted">
                    {projectKey.trim()
                      ? "Pulls tickets from the project key above into this project's memory. Re-run anytime to re-sync."
                      : "Enter a project key above first."}
                  </span>
                </div>
                {importMsg && (
                  <p
                    className={`mt-2 rounded-lg border px-3 py-2 text-[13px] ${
                      importMsg.ok
                        ? "border-success/35 bg-success/12 text-success"
                        : "border-danger/35 bg-danger/12 text-danger"
                    }`}
                  >
                    {importMsg.ok ? "✓ " : ""}
                    {importMsg.text}
                  </p>
                )}
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}

function JiraGlyph() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none">
      <path
        d="M12 2l9 9-9 9-4.5-4.5L12 11 7.5 6.5 12 2z"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinejoin="round"
        className="text-accent"
      />
    </svg>
  );
}
