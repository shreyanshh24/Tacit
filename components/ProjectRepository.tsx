"use client";

import { useEffect, useState } from "react";

interface Connection {
  projectId: number;
  configured: boolean;
  installUrl?: string;
  login?: string;
  repo?: string;
  error?: string;
  repositories?: { id: number; name: string }[];
}

const button =
  "rounded-lg border border-line-strong px-3 py-2 text-sm text-foreground hover:bg-surface disabled:opacity-50";

export default function ProjectRepository({
  projectId,
  demo,
  owner,
}: {
  projectId: number;
  demo: boolean;
  owner: boolean;
}) {
  if (demo) return <LegacyRepository projectId={projectId} />;
  if (!owner)
    return (
      <p className="mb-8 text-sm text-muted">
        Only the project owner can connect GitHub.
      </p>
    );
  return <ConnectionSettings projectId={projectId} />;
}

function ConnectionSettings({ projectId }: { projectId: number }) {
  const [data, setData] = useState<Connection>();
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
  const [selected, setSelected] = useState("");
  const [notice, setNotice] = useState("");
  const endpoint = "/api/github/connection";
  useEffect(() => {
    const controller = new AbortController();
    fetch(endpoint, { signal: controller.signal, cache: "no-store" })
      .then((r) => r.json())
      .then((result: Connection) => {
        if (controller.signal.aborted) return;
        if (result.projectId !== projectId) throw new Error();
        setData(result);
        setSelected(
          String(
            result.repositories?.find((r) => r.name === result.repo)?.id ?? "",
          ),
        );
        if (
          new URLSearchParams(window.location.search).get("github") === "failed"
        ) {
          setNotice(
            "GitHub did not connect. Retry with the same account or disconnect before switching.",
          );
          window.history.replaceState(null, "", window.location.pathname);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted)
          setNotice("Could not load GitHub settings. Refresh this page.");
      });
    return () => controller.abort();
  }, [attempt, projectId]);

  async function change(method: "POST" | "PUT" | "DELETE") {
    if (
      method === "DELETE" &&
      !confirm(
        "Disconnect GitHub from all your Tacit projects? This removes your saved credentials and repository links. Imported history stays.",
      )
    )
      return;
    if (
      method === "PUT" &&
      data?.repo &&
      !confirm(
        "Switch the repository used by agents and sync? Existing schedules will use the new repository. Imported history stays.",
      )
    )
      return;
    setBusy(true);
    try {
      const response = await fetch(endpoint, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId, repositoryId: Number(selected) }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error();
      if (method === "POST") {
        window.location.assign(result.url);
        return;
      }
      setData(undefined);
      setNotice(
        method === "DELETE"
          ? "Disconnected from Tacit. Revoke the grant in GitHub Settings if needed."
          : "Repository access verified and saved.",
      );
      setAttempt((n) => n + 1);
    } catch {
      setNotice(
        "Could not update GitHub. Check access and refresh the repository list.",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="mb-10 space-y-4 rounded-xl border border-line bg-surface p-5 text-sm text-ink">
      <h2 className="font-semibold">GitHub repository</h2>
      <p className="text-muted">
        All three agents and document sync use this project’s repository.
      </p>
      {!data && !notice && <p>Checking GitHub connection…</p>}
      {data && !data.configured && (
        <p>
          GitHub App setup required. Follow{" "}
          <code>docs/github-connection.md</code> to configure this server.
        </p>
      )}
      {data?.login && (
        <p>
          Connected as <strong>@{data.login}</strong> ·{" "}
          {data.repo || "No repository selected"}
        </p>
      )}
      {data?.error && <p role="alert">{data.error}</p>}
      {data?.repositories && data.repositories.length > 0 && (
        <div className="flex flex-wrap gap-2">
          <select
            aria-label="Project repository"
            className="min-w-0 flex-1 rounded-lg border border-line bg-surface p-2"
            value={selected}
            disabled={busy}
            onChange={(e) => setSelected(e.target.value)}
          >
            <option value="">Select a repository</option>
            {data.repositories.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}
              </option>
            ))}
          </select>
          <button
            className={button}
            disabled={!selected || busy}
            onClick={() => change("PUT")}
          >
            Save repository
          </button>
        </div>
      )}
      {data?.repositories?.length === 0 && (
        <p>
          Install the GitHub App on the repositories you want to use, then
          refresh.
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {data?.configured && (
          <button
            className={button}
            disabled={busy}
            onClick={() => change("POST")}
          >
            {data.login ? "Reconnect GitHub" : "Connect GitHub"}
          </button>
        )}
        {data?.configured && data.installUrl && (
          <a
            className={button}
            target="_blank"
            rel="noreferrer"
            href={data.installUrl}
          >
            Manage repository access ↗
          </a>
        )}
        {data?.login && (
          <>
            <button
              className={button}
              disabled={busy}
              onClick={() => {
                setNotice("");
                setData(undefined);
                setAttempt((n) => n + 1);
              }}
            >
              Refresh list
            </button>
            <button
              className={button}
              disabled={busy}
              onClick={() => change("DELETE")}
            >
              Disconnect account
            </button>
          </>
        )}
      </div>
      {notice && <p role="status">{notice}</p>}
      {data?.repo && !data.error && data.repositories?.some(r => r.name === data.repo && String(r.id) === selected) && (
        <RepositoryPreview key={data.repo} projectId={projectId} repo={data.repo} />
      )}
    </section>
  );
}

type OpenPR = { number: number; title: string; baseRefName: string };

function RepositoryPreview({ projectId, repo }: { projectId: number; repo: string }) {
  const [busy, setBusy] = useState(false);
  const [branches, setBranches] = useState<string[] | null>();
  const [prs, setPrs] = useState<OpenPR[] | null>();

  async function show() {
    setBusy(true);
    async function read<T,>(field: "branches" | "prs"): Promise<T[] | null> {
      try {
        const res = await fetch("/api/github/" + field, { cache: "no-store" });
        const data = await res.json();
        if (!res.ok || data.projectId !== projectId || data.repo !== repo || !Array.isArray(data[field])) return null;
        return data[field];
      } catch { return null; }
    }
    const [names, pulls] = await Promise.all([read<string>("branches"), read<OpenPR>("prs")]);
    setBranches(names);
    setPrs(pulls);
    setBusy(false);
  }

  return (
    <div className="border-t border-line pt-4">
      <button className={button} onClick={show} disabled={busy}>
        {busy ? "Loading GitHub…" : branches === undefined ? "Show branches and open PRs" : "Refresh branches and open PRs"}
      </button>
      {!busy && branches !== undefined && (
        <div className="mt-4 grid gap-4 sm:grid-cols-2" aria-live="polite">
          <div>
            <h3 className="mb-2 font-medium">Branches</h3>
            {branches === null ? "Could not load branches." : !branches.length ? "No branches." :
              <ul className="max-h-48 space-y-1 overflow-auto">{branches.map(name =>
                <li className="break-all font-mono text-xs" key={name}>{name}</li>)}</ul>}
          </div>
          <div>
            <h3 className="mb-2 font-medium">Open pull requests</h3>
            {!prs ? "Could not load pull requests." : !prs.length ? "No open pull requests." :
              <ul className="max-h-48 space-y-2 overflow-auto">{prs.map(pr =>
                <li key={pr.number}><a className="text-accent hover:underline" target="_blank" rel="noreferrer"
                  href={`https://github.com/${repo}/pull/${pr.number}`}>#{pr.number} {pr.title}</a> → {pr.baseRefName}</li>)}</ul>}
          </div>
        </div>
      )}
    </div>
  );
}

function LegacyRepository({ projectId }: { projectId: number }) {
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{
    repo?: string;
    error?: string;
  } | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/github/repository", {
      cache: "no-store",
      signal: controller.signal,
    })
      .then((response) => response.json())
      .then((data) => {
        if (!controller.signal.aborted) setResult(data);
      })
      .catch(() => {
        if (!controller.signal.aborted)
          setResult({ error: "GitHub check failed. Try again." });
      });
    return () => controller.abort();
  }, [attempt]);

  return (
    <section className="mb-10 rounded-xl border border-line bg-surface p-5">
      <h2 className="text-sm font-semibold text-foreground">
        GitHub repository
      </h2>
      <p className="mt-1 text-sm text-muted">
        Project #{projectId} · Shared by all three agents and document sync.
      </p>
      <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
        <p
          role="status"
          className={result?.repo ? "text-sm text-success" : "text-sm text-ink"}
        >
          {result?.repo
            ? `Read access verified · ${result.repo}`
            : (result?.error ?? "Checking GitHub access…")}
        </p>
        <button
          disabled={!result}
          onClick={() => {
            setResult(null);
            setAttempt((n) => n + 1);
          }}
          className="rounded-lg border border-line-strong px-3 py-2 text-sm text-foreground disabled:opacity-50"
        >
          Check access
        </button>
      </div>
      {result?.error && (
        <p className="mt-3 text-sm text-muted">
          Add <code>{`"${projectId}":"owner/repository"`}</code> to the{" "}
          <code>TACIT_SOURCE_REPOSITORIES</code> map in <code>.env.local</code>{" "}
          and restart Tacit.
        </p>
      )}
    </section>
  );
}
