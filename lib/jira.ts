// Live Jira Cloud connector. Uses Basic auth (email + API token) against the
// Jira REST API v3 and maps issues into Tacit's document shape.
//
// A connection can be passed per-project; if omitted, it falls back to the
// JIRA_* environment variables (useful for local/dev).

import { hosted } from "./hosted";

export interface JiraConnection {
  baseUrl: string;
  email: string;
  token: string;
}

/** Loosely-typed connection input (fields may be null when read from the DB). */
export type ConnInput = {
  baseUrl?: string | null;
  email?: string | null;
  token?: string | null;
};

export interface JiraDocument {
  relatedKeys: string[];
  source: "jira";
  source_id: string;
  author: string;
  ts: string;
  title: string;
  content: string;
}

export interface JiraIssueOption {
  key: string;
  summary: string;
  url: string;
}

function resolveConn(conn?: ConnInput | null): JiraConnection {
  // On a public site the server's own login must never stand in for someone's project.
  const selected=conn??(hosted()?{}:{baseUrl:process.env.JIRA_BASE_URL,email:process.env.JIRA_EMAIL,token:process.env.JIRA_API_TOKEN});
  return {
    baseUrl:(selected.baseUrl||"").replace(/\/$/,""),
    email:selected.email||"",
    token:selected.token||"",
  };
}

function assertConn(c: JiraConnection) {
  const missing = [
    !c.baseUrl && "base URL",
    !c.email && "email",
    !c.token && "API token",
  ].filter(Boolean);
  if (missing.length) {
    throw new Error(
      `Jira is not connected (missing ${missing.join(", ")}). Ask the project owner to connect Jira in Settings.`
    );
  }
}

function authHeader(c: JiraConnection): string {
  return `Basic ${Buffer.from(`${c.email}:${c.token}`).toString("base64")}`;
}

/** Build a browse URL for an issue key. */
export function jiraIssueUrl(key: string, baseUrl?: string | null): string {
  const b = (baseUrl || process.env.JIRA_BASE_URL || "").replace(/\/$/, "");
  return b && key ? `${b}/browse/${key}` : "";
}

/** Recursively flatten an Atlassian Document Format (ADF) node into plain text. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function adfToText(node: any): string {
  if (node == null) return "";
  if (typeof node === "string") return node;
  if (Array.isArray(node)) return node.map(adfToText).join("");
  if (node.type === "text") return node.text || "";
  if (node.type === "hardBreak") return "\n";

  const inner = node.content ? adfToText(node.content) : "";
  switch (node.type) {
    case "paragraph":
    case "heading":
    case "blockquote":
      return inner + "\n";
    case "listItem":
      return `- ${inner.trim()}\n`;
    default:
      return inner;
  }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function mapIssue(issue: any, baseUrl: string): JiraDocument {
  const f = issue.fields ?? {};
  const related = new Set<string>();
  for (const link of Array.isArray(f.issuelinks) ? f.issuelinks : []) {
    if (link?.type?.name !== "Relates") continue;
    const key = link.inwardIssue?.key ?? link.outwardIssue?.key;
    if (typeof key === "string") related.add(key.toUpperCase());
  }
  const description =
    typeof f.description === "string" ? f.description : adfToText(f.description);

  const comments: string = (f.comment?.comments ?? [])
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    .map((c: any) => {
      const who = c.author?.displayName ?? "Unknown";
      const body = typeof c.body === "string" ? c.body : adfToText(c.body);
      return `${who}: ${body.trim()}`;
    })
    .join("\n");

  const content = [description.trim(), comments.trim()].filter(Boolean).join("\n\n");

  // Prefix the browse URL so it can be surfaced later if needed.
  void baseUrl;

  return {
    source: "jira",
    source_id: issue.key,
    relatedKeys: [...related],
    author: f.reporter?.displayName ?? "Unknown",
    ts: f.created ?? new Date().toISOString(),
    title: f.summary ?? issue.key,
    content: content || f.summary || "",
  };
}

async function jiraGet(
  c: JiraConnection,
  jql: string,
  fields: string,
  maxResults: number
) {
  const headers = { Authorization: authHeader(c), Accept: "application/json" };
  const qs = `jql=${encodeURIComponent(jql)}&maxResults=${maxResults}&fields=${encodeURIComponent(fields)}`;
  const enhanced = `${c.baseUrl}/rest/api/3/search/jql?${qs}`;
  const legacy = `${c.baseUrl}/rest/api/3/search?${qs}`;

  let res = await fetch(enhanced, { headers });
  if (res.status === 404 || res.status === 410) res = await fetch(legacy, { headers });

  if (!res.ok) {
    const body = await res.text().catch(() => "");
    if (res.status === 401 || res.status === 403) {
      throw new Error(
        `Jira auth failed (${res.status}). Check the connected email and API token.`
      );
    }
    throw new Error(`Jira API error ${res.status}: ${body.slice(0, 250)}`);
  }
  return res.json();
}

/** Lightweight list of issues (key + summary) for a ticket picker. */
export async function fetchJiraIssueList(
  projectKey: string,
  conn?: ConnInput | null
): Promise<JiraIssueOption[]> {
  const c = resolveConn(conn);
  assertConn(c);
  const key = projectKey.trim().toUpperCase();
  const jql = `project = "${key}" ORDER BY created ASC`;
  const data = await jiraGet(c, jql, "summary", 100);
  const issues = Array.isArray(data.issues) ? data.issues : [];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return issues.map((i: any) => ({
    key: i.key,
    summary: i.fields?.summary ?? i.key,
    url: jiraIssueUrl(i.key, c.baseUrl),
  }));
}

/** Build a minimal ADF document from plain text (one paragraph per line). */
function textToAdf(text: string) {
  const lines = text.split("\n");
  return {
    type: "doc",
    version: 1,
    content: lines.map((line) => ({
      type: "paragraph",
      content: line ? [{ type: "text", text: line }] : [],
    })),
  };
}

/** Post a comment to a Jira issue. Returns the created comment id. */
export async function jiraComment(
  issueKey: string,
  body: string,
  conn?: ConnInput | null
): Promise<{ id: string; url: string }> {
  const c = resolveConn(conn);
  assertConn(c);
  const key = issueKey.trim().toUpperCase();
  const res = await fetch(`${c.baseUrl}/rest/api/3/issue/${key}/comment`, {
    method: "POST",
    headers: {
      Authorization: authHeader(c),
      Accept: "application/json",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ body: textToAdf(body) }),
  });
  if (!res.ok) {
    const t = await res.text().catch(() => "");
    throw new Error(`Jira comment failed ${res.status}: ${t.slice(0, 250)}`);
  }
  const data = await res.json();
  return { id: data.id, url: jiraIssueUrl(key, c.baseUrl) };
}

/** Transition a Jira issue to a status by name (e.g. "In Progress", "Done"). */
export async function jiraTransition(
  issueKey: string,
  toStatus: string,
  conn?: ConnInput | null
): Promise<void> {
  const c = resolveConn(conn);
  assertConn(c);
  const key = issueKey.trim().toUpperCase();
  const headers = {
    Authorization: authHeader(c),
    Accept: "application/json",
    "Content-Type": "application/json",
  };
  const listRes = await fetch(`${c.baseUrl}/rest/api/3/issue/${key}/transitions`, {
    headers,
  });
  if (!listRes.ok) {
    throw new Error(`Jira transitions lookup failed ${listRes.status}`);
  }
  const data = await listRes.json();
  const match = (data.transitions ?? []).find(
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (t: any) => t.name?.toLowerCase() === toStatus.toLowerCase()
  );
  if (!match) {
    throw new Error(`No transition to "${toStatus}" available for ${key}`);
  }
  const res = await fetch(`${c.baseUrl}/rest/api/3/issue/${key}/transitions`, {
    method: "POST",
    headers,
    body: JSON.stringify({ transition: { id: match.id } }),
  });
  if (!res.ok) {
    const t = await res.text().catch(() => "");
    throw new Error(`Jira transition failed ${res.status}: ${t.slice(0, 250)}`);
  }
}

/** Fetch up to 50 issues for a project and map them to documents. */
export async function fetchJiraIssues(
  projectKey: string,
  conn?: ConnInput | null
): Promise<JiraDocument[]> {
  const c = resolveConn(conn);
  assertConn(c);
  const key = projectKey.trim().toUpperCase();
  const jql = `project = "${key}" ORDER BY created ASC`;
  const data = await jiraGet(c, jql, "summary,description,created,reporter,comment,issuelinks", 50);
  const issues = Array.isArray(data.issues) ? data.issues : [];
  return issues.map((i: unknown) => mapIssue(i, c.baseUrl));
}

/** A 404 supports an owner's deletion confirmation but can also mean missing access. */
export async function checkJiraIssueVisibility(
  issueKey: string,
  conn: ConnInput,
): Promise<"visible" | "not-found" | "unverified"> {
  const c = resolveConn(conn);
  assertConn(c);
  try {
    const res = await fetch(`${c.baseUrl}/rest/api/3/issue/${encodeURIComponent(issueKey)}?fields=summary`, {
      headers: { Authorization: authHeader(c), Accept: "application/json" },
      cache: "no-store",
      signal: AbortSignal.timeout(10_000),
    });
    if (res.ok) return "visible";
    return res.status === 404 ? "not-found" : "unverified";
  } catch {
    return "unverified";
  }
}
