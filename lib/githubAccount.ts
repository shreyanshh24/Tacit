import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { AsyncLocalStorage } from "node:async_hooks";
import { getDb } from "./db";
import { projectBinding } from "./projectRepository";

export function githubConfig() {
  const clientId = process.env.GITHUB_CLIENT_ID?.trim();
  const secret = process.env.GITHUB_CLIENT_SECRET?.trim();
  const key = process.env.TACIT_GITHUB_KEY?.trim();
  const origin = process.env.TACIT_ORIGIN || "http://localhost:3000";
  if (
    !clientId ||
    !secret ||
    !key ||
    !/^[a-f0-9]{64}$/i.test(key) ||
    !/^(https:\/\/[^/?#]+|http:\/\/localhost(:\d+)?)$/.test(origin)
  )
    return;
  return {
    clientId,
    secret,
    key: Buffer.from(key, "hex"),
    origin,
    redirect: origin + "/api/github/callback",
  };
}

interface Grant {
  access_token: string;
  refresh_token?: string;
  expires: number;
}
interface Account {
  github_id: number;
  login: string;
  encrypted: string;
}
export function account(member: number) {
  return getDb()
    .prepare(
      "SELECT github_id,login,encrypted FROM github_accounts WHERE member_id=?",
    )
    .get(member) as Account | undefined;
}

function seal(member: number, id: number, grant: Grant) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", githubConfig()!.key, iv);
  cipher.setAAD(Buffer.from(member + ":" + id));
  return Buffer.concat([
    iv,
    cipher.update(JSON.stringify(grant)),
    cipher.final(),
    cipher.getAuthTag(),
  ]).toString("base64");
}
export async function exchange(fields: Record<string, string>): Promise<Grant> {
  const { clientId, secret } = githubConfig()!;
  const response = await fetch("https://github.com/login/oauth/access_token", {
    method: "POST",
    redirect: "error",
    cache: "no-store",
    signal: AbortSignal.timeout(12000),
    headers: { Accept: "application/json" },
    body: new URLSearchParams({
      client_id: clientId,
      client_secret: secret,
      ...fields,
    }),
  });
  if (!response.ok) throw new Error("GitHub exchange failed");
  const { access_token, refresh_token, expires_in } = await response.json();
  if (typeof access_token !== "string" || !access_token)
    throw new Error("Reconnect GitHub");
  return {
    access_token,
    refresh_token,
    expires: expires_in ? Date.now() + Number(expires_in) * 1000 : 0,
  };
}

export async function githubRead(token: string, path: string) {
  const res = await fetch("https://api.github.com/" + path, {
    headers: {
      Authorization: "Bearer " + token,
      Accept: "application/vnd.github+json",
    },
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(12000),
  });
  if (!res.ok) throw new Error("Check GitHub access");
  return res.json();
}

export async function connect(member: number, grant: Grant) {
  const { id, login } = await githubRead(grant.access_token, "user");
  if (!Number.isSafeInteger(id) || id <= 0 || !login)
    throw new Error("Invalid GitHub account");
  const saved = getDb()
    .prepare(
      `INSERT INTO github_accounts(member_id,github_id,login,encrypted) VALUES(?,?,?,?)
    ON CONFLICT(member_id) DO UPDATE SET login=excluded.login,encrypted=excluded.encrypted
    WHERE github_accounts.github_id=excluded.github_id`,
    )
    .run(member, id, login, seal(member, id, grant));
  if (!saved.changes) throw new Error("Disconnect before switching accounts");
}

const refreshing = new Map<number, Promise<string>>();
async function readToken(member: number) {
  const row = account(member);
  if (!row) throw new Error("Connect GitHub");
  const bytes = Buffer.from(row.encrypted, "base64");
  const cipher = createDecipheriv(
    "aes-256-gcm",
    githubConfig()!.key,
    bytes.subarray(0, 12),
  );
  cipher.setAAD(Buffer.from(member + ":" + row.github_id));
  cipher.setAuthTag(bytes.subarray(-16));
  const grant: Grant = JSON.parse(
    Buffer.concat([
      cipher.update(bytes.subarray(12, -16)),
      cipher.final(),
    ]).toString(),
  );
  if (!grant.expires || grant.expires > Date.now() + 60000)
    return grant.access_token;
  if (!grant.refresh_token) throw new Error("Reconnect GitHub");
  const fresh = await exchange({
    grant_type: "refresh_token",
    refresh_token: grant.refresh_token,
  });
  const changed = getDb()
    .prepare(
      "UPDATE github_accounts SET encrypted=? WHERE member_id=? AND encrypted=?",
    )
    .run(seal(member, row.github_id, fresh), member, row.encrypted);
  if (!changed.changes) throw new Error("GitHub connection changed");
  return fresh.access_token;
}

export function tokenFor(member: number) {
  const pending = refreshing.get(member);
  if (pending) return pending;
  const token = readToken(member).finally(() => refreshing.delete(member));
  refreshing.set(member, token);
  return token;
}

async function pages(token: string, path: string, key: string) {
  const rows = [];
  for (let page = 1; page <= 100; page++) {
    const result = await githubRead(token, path + "?per_page=100&page=" + page);
    const batch = result[key];
    if (!Array.isArray(batch)) throw new Error("Invalid GitHub response");
    rows.push(...batch);
    if (batch.length < 100 || rows.length >= result.total_count) return rows;
  }
  throw new Error("GitHub listing too large");
}

export async function repositories(token: string) {
  const choices = new Map<number, string>();
  for (const installation of await pages(
    token,
    "user/installations",
    "installations",
  )) {
    if (installation.suspended_at || !Number.isSafeInteger(installation.id))
      continue;
    for (const r of await pages(
      token,
      "user/installations/" + installation.id + "/repositories",
      "repositories",
    )) {
      if (
        Number.isSafeInteger(r.id) &&
        !r.disabled &&
        /^[a-z0-9-]+\/[a-z0-9_.-]+$/i.test(r.full_name)
      )
        choices.set(r.id, r.full_name.toLowerCase());
    }
  }
  return [...choices]
    .map(([id, name]) => ({ id, name }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

// Keep concurrent agent jobs independent. Never set process.env.GH_TOKEN.
export const githubContext = new AsyncLocalStorage<{
  project: number;
  member: number;
  repo: string;
  id: number;
  token: string;
}>();
export async function inProject<T>(
  project: number,
  repo: string,
  task: () => Promise<T>,
): Promise<T> {
  const binding = projectBinding(project);
  if (!binding) return task();
  if (binding.repo !== repo || !binding.repository_id)
    throw new Error("Check project repository");
  const token = await tokenFor(binding.member_id);
  // Public repositories may remain readable after removal from the installation.
  const allowed = await repositories(token);
  if (!allowed.some((r) => r.id === binding.repository_id && r.name === repo))
    throw new Error(
      "Repository access removed. Check the GitHub App installation.",
    );
  return githubContext.run(
    {
      project,
      member: binding.member_id,
      repo,
      id: binding.repository_id,
      token,
    },
    task,
  );
}
