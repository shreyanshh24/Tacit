import { createHash } from "node:crypto";
import { cookies } from "next/headers";
import {operationsDb} from "@/lib/workspaceDb";
import {
  getSession,
  hashToken,
  newToken,
  SESSION_COOKIE,
  cookieOptions,
} from "@/lib/session";
import {
  account,
  githubConfig,
  githubRead,
  repositories,
  tokenFor,
} from "@/lib/githubAccount";
import { projectBinding } from "@/lib/projectRepository";

function json(data: object, status = 200) {
  return Response.json(data, {
    status,
    headers: { "Cache-Control": "no-store" },
  });
}
const denied = () =>
  json({ error: "Select a project you own and check GitHub access." }, 403);

async function owner() {
  const { memberId, projectId, teamId } = await getSession();
  if (
    !memberId ||
    !projectId ||
    !teamId ||
    (await projectBinding(projectId))?.member_id !== memberId
  )
    return;
  return { memberId, projectId };
}

export async function GET() {
  const user = await owner();
  if (!user) return denied();
  const { memberId, projectId } = user;
  const slug = process.env.GITHUB_APP_SLUG;
  const data = {
    projectId,
    configured: !!githubConfig(),
    repo: (await projectBinding(projectId))?.repo,
    installUrl:
      slug && /^[a-z0-9-]+$/i.test(slug)
        ? "https://github.com/apps/" + slug + "/installations/new"
        : undefined,
    login: (await account(memberId))?.login,
  };
  if (!data.configured || !data.login) return json(data);
  try {
    return json({
      ...data,
      repositories: await repositories(await tokenFor(memberId)),
    });
  } catch {
    return json(
      {
        ...data,
        error:
          "Cannot list repositories. Check your GitHub App installation or reconnect.",
      },
      403,
    );
  }
}

async function change(req: Request, action: "connect" | "save" | "disconnect") {
  const config = githubConfig();
  if (
    req.headers.get("origin") !==
      (config?.origin ?? process.env.TACIT_ORIGIN ?? "http://localhost:3000") ||
    req.headers.get("content-type")?.split(";")[0] !== "application/json"
  )
    return denied();
  const user = await owner();
  const body = await req.json().catch(() => null);
  if (!user || body?.projectId !== user.projectId) return denied();
  const { memberId, projectId } = user;
  const db=operationsDb();
  if (action === "disconnect") {
    await db.disconnect(memberId);
    return json({ ok: true });
  }
  if (!config) return json({ error: "GitHub App setup required." }, 503);
  if (action === "connect") {
    const store = await cookies();
    const state = newToken(),
      verifier = newToken();
    const session = store.get(SESSION_COOKIE)?.value;
    if (!session) return denied();
    await db.attempt(projectId,memberId,hashToken(state),hashToken(session),Date.now());
    store.set("tacit_github_pkce", verifier, { ...cookieOptions, maxAge: 600 });
    const params = new URLSearchParams({
      state,
      client_id: config.clientId,
      redirect_uri: config.redirect,
      code_challenge: createHash("sha256").update(verifier).digest("base64url"),
      code_challenge_method: "S256",
    });
    return json({ url: "https://github.com/login/oauth/authorize?" + params });
  }
  try {
    const id = body.repositoryId;
    const identity = (await account(memberId))?.github_id;
    if (!identity || !Number.isSafeInteger(id)) return denied();
    const token = await tokenFor(memberId);
    const repo = (await repositories(token)).find((r) => r.id === id)?.name;
    if (!repo) return denied();
    const info = await githubRead(token, "repos/" + repo);
    if (
      info.id !== id ||
      info.full_name.toLowerCase() !== repo ||
      !Array.isArray(
        await githubRead(token, "repos/" + repo + "/branches?per_page=1"),
      )
    )
      return denied();
    if (
      (await account(memberId))?.github_id !== identity ||
      (await projectBinding(projectId))?.member_id !== memberId
    )
      return denied();
    if(!await db.bind(projectId,memberId,identity,id,repo)) return denied();
    return json({ repo });
  } catch {
    return denied();
  }
}
export const POST = (req: Request) => change(req, "connect");
export const PUT = (req: Request) => change(req, "save");
export const DELETE = (req: Request) => change(req, "disconnect");
