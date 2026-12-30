import { after, mock, test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { openSqliteFixture } from "./sqliteFixture";

const jar = new Map<string, string>();
mock.module("next/headers", {
  namedExports: {
    cookies: async () => ({
      get: (k: string) => (jar.has(k) ? { value: jar.get(k) } : undefined),
      set: (k: string, v: string) => jar.set(k, v),
      delete: (k: string) => jar.delete(k),
    }),
  },
});
const { db, close } = openSqliteFixture();
after(close);
const origin = "http://localhost:3000";
Object.assign(process.env, {
  GOOGLE_CLIENT_ID: "fixture",
  TACIT_SOURCE_REPOSITORIES: '{"10":"shared/admin"}',
  GITHUB_CLIENT_ID: "fixture",
  GITHUB_CLIENT_SECRET: "secret",
  TACIT_GITHUB_KEY: randomBytes(32).toString("hex"),
  TACIT_ORIGIN: origin,
});
const request = (body: object, method = "POST") =>
  new Request(origin + "/api/github/connection", {
    method,
    headers: { origin, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
async function login(id: number) {
  const session = await import("../lib/session");
  await session.signInGoogle(String(id), id + "@example.org", "User" + id);
  const s = await session.getSession();
  db.prepare(
    "INSERT OR IGNORE INTO projects(id,name,team_id,owner_member_id) VALUES(?,?,?,?)",
  ).run(id, "Test" + id, s.teamId, s.memberId);
  await session.writeSession({ ...s, projectId: id });
}
test("Google projects never inherit the server's GitHub identity", async () => {
  await login(10);
  const { repositoryForProject } = await import("../lib/projectRepository");
  assert.equal(await repositoryForProject(10), undefined);
});
test("GitHub approval is session bound, single use and project selections use only the owner's repositories", async (t) => {
  const api = await import("../app/api/github/connection/route");
  const callback = await import("../app/api/github/callback/route");
  const { repositoryForProject } = await import("../lib/projectRepository");
  let denied = false,
    removed = false,
    exchanges = 0;
  t.mock.method(
    globalThis,
    "fetch",
    async (input: string, options: RequestInit) => {
      const url = new URL(input);
      if (url.hostname === "github.com") {
        exchanges++;
        const params = new URLSearchParams(String(options.body));
        assert.ok(params.get("code_verifier"));
        return Response.json({
          access_token: "private-" + params.get("code"),
          expires_in: 3600,
        });
      }
      assert.equal(url.hostname, "api.github.com");
      const token = new Headers(options.headers).get("authorization");
      const id =
        token === "Bearer private-10"
          ? 10
          : token === "Bearer private-20"
            ? 20
            : 0;
      assert.ok(id);
      if (denied) return new Response(null, { status: 403 });
      const repo = { id, full_name: "org/project" + id };
      if (url.pathname === "/user")
        return Response.json({ id, login: "dev" + id });
      if (url.pathname === "/user/installations")
        return Response.json({ installations: removed ? [] : [{ id }] });
      if (url.pathname === "/user/installations/" + id + "/repositories")
        return Response.json({ repositories: [repo] });
      if (url.pathname === "/repos/" + repo.full_name + "/branches")
        return Response.json([]);
      if (url.pathname === "/repos/" + repo.full_name)
        return Response.json(repo);
      return new Response(null, { status: 404 });
    },
  );
  const begin = async (projectId: number) => {
    const result = await api.POST(request({ projectId }));
    const url = new URL((await result.json()).url);
    assert.equal(url.searchParams.get("code_challenge_method"), "S256");
    return url.searchParams.get("state")!;
  };
  const finish = (state: string, id: number) =>
    callback.GET(
      new Request(
        origin + "/api/github/callback?code=" + id + "&state=" + state,
      ),
    );
  const save = (projectId: number, repositoryId: number) =>
    api.PUT(request({ projectId, repositoryId }, "PUT"));
  await login(10);
  const stale = await begin(10);
  await login(20);
  await finish(stale, 10);
  assert.equal(exchanges, 0);
  for (const id of [20, 10]) {
    await login(id);
    const state = await begin(id);
    await finish(state, id);
    await finish(state, id);
    const data = await (await api.GET()).json();
    assert.equal(data.login, "dev" + id);
    assert.deepEqual(
      data.repositories.map((r: { id: number }) => r.id),
      [id],
    );
    assert.doesNotMatch(JSON.stringify(data), /private-|secret/);
    assert.equal((await save(30 - id, id)).status, 403);
    assert.equal((await save(id, 30 - id)).status, 403);
    assert.equal((await save(id, id)).status, 200);
    assert.equal(await repositoryForProject(id), "org/project" + id);
  }
  assert.equal(exchanges, 2);
  assert.doesNotMatch(
    JSON.stringify(db.prepare("SELECT * FROM github_accounts").all()),
    /private-/,
  );
  const commands: string[] = [];
  t.mock.method(
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require("node:child_process"),
    "spawn",
    (_cmd: string, args: string[], opts: { env: NodeJS.ProcessEnv }) => {
      const child = Object.assign(new EventEmitter(), {
        stdout: new PassThrough(),
        stderr: new PassThrough(),
      });
      const id = args.join(" ").includes("project10") ? 10 : 20;
      assert.equal(opts.env.GH_TOKEN, "private-" + id);
      assert.equal(opts.env.GITHUB_CLIENT_SECRET, undefined);
      assert.equal(opts.env.TACIT_GITHUB_KEY, undefined);
      commands.push(String(id));
      queueMicrotask(() => {
        child.stdout.write(
          args[1] === "repos/org/project" + id
            ? JSON.stringify({ id, full_name: "org/project" + id })
            : "[]",
        );
        child.emit("close", denied ? 1 : 0);
      });
      return child;
    },
  );
  const { inProject } = await import("../lib/githubAccount");
  const { validateRepository } = await import("../lib/github");
  await Promise.all(
    [10, 20].map((id) =>
      inProject(id, "org/project" + id, () =>
        validateRepository("org/project" + id),
      ),
    ),
  );
  assert.deepEqual(commands.sort(), ["10", "10", "20", "20"]);
  const check = await import("../app/api/github/repository/route");
  removed = true;
  assert.equal(
    (await check.GET()).status,
    403,
    "Removing a public repository from the App must block it even if gh can still read it",
  );
  assert.equal(commands.length, 4);
  removed = false;
  denied = true;
  assert.equal((await save(10, 10)).status, 403);
  assert.equal(
    (await (await import("../app/api/github/repository/route")).GET()).status,
    403,
  );
  assert.equal(
    (await api.DELETE(request({ projectId: 10 }, "DELETE"))).status,
    200,
  );
  assert.equal(await repositoryForProject(10), undefined);
  assert.equal(await repositoryForProject(20), "org/project20");
});

test("concurrent jobs refresh one expiring grant once and persist the rotated credentials", async t => {
  await login(30);
  const { memberId } = await (await import("../lib/session")).getSession();
  assert.ok(memberId);
  const { connect, tokenFor, account } = await import("../lib/githubAccount");
  let refreshes = 0;
  t.mock.method(globalThis, "fetch", async (url: string, options: RequestInit) => {
    if (url === "https://api.github.com/user")
      return Response.json({id: 30, login: "dev30"});
    assert.equal(url, "https://github.com/login/oauth/access_token");
    const params = new URLSearchParams(String(options.body));
    assert.equal(params.get("grant_type"), "refresh_token");
    assert.equal(params.get("refresh_token"), "old-refresh");
    refreshes++;
    return Response.json({access_token: "rotated-access", refresh_token: "rotated-refresh", expires_in: 3600});
  });
  await connect(memberId, {access_token: "old-access", refresh_token: "old-refresh", expires: Date.now()-1});
  const tokens = await Promise.all([tokenFor(memberId), tokenFor(memberId)]);
  assert.deepEqual(tokens, ["rotated-access", "rotated-access"]);
  assert.equal(await tokenFor(memberId), "rotated-access");
  assert.equal(refreshes, 1);
  assert.doesNotMatch(JSON.stringify(await account(memberId)), /rotated-|old-/);
});
