import { cookies } from "next/headers";
import { getSession, hashToken, SESSION_COOKIE } from "@/lib/session";
import { getDb } from "@/lib/db";
import { githubConfig, connect, exchange } from "@/lib/githubAccount";
import { projectBinding } from "@/lib/projectRepository";

export async function GET(req: Request) {
  const config = githubConfig();
  if (!config)
    return new Response("GitHub App setup required.", { status: 503 });
  const finish = (result: string) =>
    new Response(null, {
      status: 303,
      headers: {
        Location: config.origin + "/settings?github=" + result,
        "Cache-Control": "no-store",
        "Referrer-Policy": "no-referrer",
      },
    });
  const params = new URL(req.url).searchParams;
  const code = params.get("code"),
    state = params.get("state");
  const { memberId, projectId } = await getSession();
  const jar = await cookies();
  const session = jar.get(SESSION_COOKIE)?.value,
    verifier = jar.get("tacit_github_pkce")?.value;
  if (
    !code ||
    !state ||
    !session ||
    !verifier ||
    !memberId ||
    !projectId ||
    projectBinding(projectId)?.member_id !== memberId
  )
    return finish("failed");
  const used = getDb()
    .prepare(
      `DELETE FROM github_attempts WHERE state_hash=? AND session_hash=?
    AND member_id=? AND project_id=? AND expires_at>?`,
    )
    .run(hashToken(state), hashToken(session), memberId, projectId, Date.now());
  if (!used.changes) return finish("failed");
  jar.delete("tacit_github_pkce");
  try {
    const grant = await exchange({
      code,
      code_verifier: verifier,
      redirect_uri: config.redirect,
    });
    await connect(memberId, grant);
    return finish("connected");
  } catch {
    return finish("failed");
  }
}
