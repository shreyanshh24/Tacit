// Project-specific GitHub App credentials, with local gh only for legacy projects.
import { githubContext } from "./githubAccount";
import { projectBinding } from "./projectRepository";
import { childEnvironment } from "./childEnvironment";
import { githubRest } from "./githubRest";
import { hosted } from "./hosted";
// Used to list PRs, read diffs, post PR comments, and prepare a local working
// clone that autonomous agents operate on.

import { spawn } from "child_process";
import os from "os";
import path from "path";
import fs from "fs";

async function run(
  cmd: string,
  args: string[],
  opts: { cwd?: string; input?: string; timeoutMs?: number } = {}
): Promise<string> {
  const ctx = githubContext.getStore();
  const binding = ctx ? await projectBinding(ctx.project) : undefined;
  if (hosted()) {
    if (!ctx || cmd !== "gh") throw new Error("This needs programs that are only on your own computer.");
    if (binding?.member_id !== ctx.member || binding.repository_id !== ctx.id || binding.repo !== ctx.repo)
      throw new Error("GitHub connection changed. Retry the operation.");
    return githubRest(args, { token: ctx.token, input: opts.input, timeoutMs: opts.timeoutMs });
  }
  return new Promise((resolve, reject) => {
    const env = ctx ? childEnvironment() : { ...process.env };
    delete env.TACIT_REHEARSAL_PASSWORD;
    if (ctx) {
      if (binding?.member_id !== ctx.member || binding.repository_id !== ctx.id || binding.repo !== ctx.repo)
        throw new Error("GitHub connection changed. Retry the operation.");
      env.GH_HOST = "github.com";
      env.GH_PROMPT_DISABLED = "1";
      if (cmd === "git") {
        env.GIT_TERMINAL_PROMPT = "0";
        env.GIT_CONFIG_COUNT = "3";
        env.GIT_CONFIG_KEY_0 = "credential.helper";
        env.GIT_CONFIG_VALUE_0 = "";
        env.GIT_CONFIG_KEY_1 = "http.https://github.com/.extraHeader";
        env.GIT_CONFIG_VALUE_1 = "Authorization: Basic " + Buffer.from("x-access-token:"+ctx.token).toString("base64");
        env.GIT_CONFIG_KEY_2 = "http.followRedirects";
        env.GIT_CONFIG_VALUE_2 = "false";
      } else env.GH_TOKEN = ctx.token;
    }
    const child = spawn(cmd, args, { cwd: opts.cwd, env });
    let out = "";
    let err = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`${cmd} timed out`));
    }, opts.timeoutMs ?? 120_000);
    child.stdout.on("data", (d) => (out += d.toString()));
    child.stderr.on("data", (d) => (err += d.toString()));
    child.on("error", reject);
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0) resolve(out);
      else reject(new Error(ctx ? "GitHub command failed. Check repository access." : `${cmd} ${args[0]} failed (${code}): ${err.slice(0, 300)}`));
    });
    if (opts.input != null) {
      child.stdin.write(opts.input);
      child.stdin.end();
    }
  });
}

export interface PullRequest {
  number: number;
  title: string;
  headRefName: string;
  baseRefName?: string;
  url: string;
  author?: string;
}

/** Reject redirects to a different repository and check read access. */
export async function validateRepository(repo: string): Promise<void> {
  try {
    const ctx = githubContext.getStore();
    if (ctx && ctx.repo !== repo) throw new Error();
    const metadata = JSON.parse(await run("gh", ["api", `repos/${repo}`], { timeoutMs: 10000 }));
    if (ctx && metadata.id !== ctx.id) throw new Error();
    if (metadata.full_name?.toLowerCase() !== repo.toLowerCase()) throw new Error();
    const branches = await run("gh", ["api", `repos/${repo}/branches?per_page=1`], { timeoutMs: 10000 });
    if (!Array.isArray(JSON.parse(branches))) throw new Error();
  } catch {
    throw new Error("Cannot verify GitHub repository access. Check project Settings.");
  }
}
export async function listOpenPRs(repo: string): Promise<PullRequest[]> {
  const out = await run("gh", [
    "pr",
    "list",
    "--repo",
    repo,
    "--state",
    "open",
    "--json",
    "number,title,headRefName,baseRefName,url,author",
  ]);
  const arr = JSON.parse(out || "[]");
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return arr.map((p: any) => ({
    number: p.number,
    title: p.title,
    headRefName: p.headRefName,
    baseRefName: p.baseRefName,
    url: p.url,
    author: p.author?.login,
  }));
}

/** List every file path in the repo at a ref (recursive git tree). */
export async function listRepoFiles(
  ref: string,
  repo: string,
  { requireComplete = false }: { requireComplete?: boolean } = {},
): Promise<string[]> {
  try {
    const out = await run(
      "gh",
      [
        "api",
        `repos/${repo}/git/trees/${ref}?recursive=1`,
      ],
      { timeoutMs: 30_000 }
    );
    const result = JSON.parse(out) as {
      truncated?: boolean;
      tree?: { type: string; path: string }[];
    };
    if (!Array.isArray(result.tree) || (requireComplete && result.truncated !== false)) {
      throw new Error(`GitHub did not return a complete file listing for ${repo}.`);
    }
    return result.tree.filter((entry) => entry.type === "blob").map((entry) => entry.path);
  } catch (error) {
    if (requireComplete) throw error;
    return [];
  }
}

/** Fetch a single file's raw text content at a ref, or null if missing. */
export async function getFileContent(
  path: string,
  ref: string,
  repo: string
): Promise<string | null> {
  try {
    return await run(
      "gh",
      [
        "api",
        "-H",
        "Accept: application/vnd.github.raw",
        `repos/${repo}/contents/${encodeURI(path)}?ref=${encodeURIComponent(ref)}`,
      ],
      { timeoutMs: 30_000 }
    );
  } catch {
    return null;
  }
}

/** List branch names on the repo (via the gh API), newest activity first-ish. */
export async function listBranches(repo: string): Promise<string[]> {
  try {
    const out = await run(
      "gh",
      ["api", "--paginate", `repos/${repo}/branches`, "-q", ".[].name"],
      { timeoutMs: 30_000 }
    );
    return out
      .split("\n")
      .map((s) => s.trim())
      .filter(Boolean);
  } catch {
    throw new Error("Could not load GitHub branches.");
  }
}

/** Read both commit IDs to detect changes during a review. */
export async function qualityPR(number: number, repo: string): Promise<{
  number: number; state: string; title?: string; head: {sha:string; ref?:string}; base: {sha:string};
}> {
  return JSON.parse(await run("gh", ["api", `repos/${repo}/pulls/${number}`], {timeoutMs:15000}));
}

/** Fetch the base repository's PR ref, never a contributor-supplied URL. */
export async function prepareQualityWorkdir(number: number, repo: string, head: string) {
  const ctx = githubContext.getStore();
  if ((ctx && ctx.repo !== repo) || !/^[a-f0-9]{40}$/.test(head) ||
      !Number.isSafeInteger(number) || number < 1) throw new Error("Invalid PR checkout.");
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "tacit-quality-"));
  try {
    await run("git", ["init", "--quiet"], { cwd });
    await run("git", ["fetch", "--no-tags", "--depth=1", "https://github.com/"+repo+".git",
      "refs/pull/"+number+"/head"], { cwd });
    if ((await run("git", ["rev-parse", "FETCH_HEAD"], { cwd })).trim() !== head)
      throw new Error("Pull request changed before checkout.");
    await run("git", ["checkout", "--detach", head], { cwd });
    return cwd;
  } catch (error) {
    cleanupWorkdir(cwd);
    throw error;
  }
}

/** Get a PR's unified diff. */
export async function getPRDiff(prNumber: number, repo: string): Promise<string> {
  return run("gh", ["pr", "diff", String(prNumber), "--repo", repo], {
    timeoutMs: 60_000,
  });
}

/** Post a comment to a PR (body via stdin to avoid shell escaping). */
export async function prComment(
  prNumber: number,
  body: string,
  repo: string
): Promise<void> {
  await run(
    "gh",
    ["pr", "comment", String(prNumber), "--repo", repo, "--body-file", "-"],
    { input: body }
  );
}

/**
 * Clone `repo` at `branch` (shallow) into a fresh temp working directory the
 * agent can read and run tests in. Returns the absolute path.
 */
export async function prepareWorkdir(
  branch: string,
  repo: string
): Promise<string> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tacit-agent-"));
  if (githubContext.getStore()) {
    try {
      if (githubContext.getStore()?.repo !== repo) throw new Error("Repository mismatch.");
      await run("git", ["clone", "--branch", branch, "--depth", "1", "--", "https://github.com/"+repo+".git", dir], {timeoutMs:180000});
      return dir;
    } catch (error) {
      cleanupWorkdir(dir);
      throw error;
    }
  }
  await run(
    "gh",
    ["repo", "clone", repo, dir, "--", "--branch", branch, "--depth", "1"],
    { timeoutMs: 180_000 }
  );
  return dir;
}

/**
 * Resolve the exact commit a prepared workdir is checked out at. Best-effort:
 * returns null on any failure so it can never break a run. Used to anchor test
 * evidence to an immutable SHA instead of a branch name that keeps moving.
 */
export async function headSha(dir: string): Promise<string | null> {
  try {
    const out = await run("git", ["-C", dir, "rev-parse", "HEAD"], { timeoutMs: 15_000 });
    const sha = String(out).trim();
    return /^[0-9a-f]{40}$/i.test(sha) ? sha : null;
  } catch {
    return null;
  }
}

/** Best-effort cleanup of a prepared workdir. */
export function cleanupWorkdir(dir: string): void {
  try {
    if (dir && dir.startsWith(os.tmpdir())) fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    /* ignore */
  }
}
