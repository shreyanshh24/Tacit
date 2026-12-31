// Autonomous agent runner. Starts a CLI with tools inside a prepared repo
// working directory, streams the transcript live into agent_runs.log (so the UI
// can watch it happen), parses the final JSON result, and posts the outcome to
// Jira / the PR.

import { runAgentProvider } from "./provider";
import {preflight} from "./preflight";
import {hosted,runsHosted} from "../hosted";
import {openToken} from "../secretBox";
import {postsAlone,type Pending} from "./postRun";
import {usingPostgres} from "../databaseMode";
import {primaryPool,pinned} from "../postgresPrimary";
import {agentQueue,type Job} from "./queue";
import type { AgentRow } from "../db";
import {
  validateRepository,
  prepareWorkdir,
  headSha,
  cleanupWorkdir,
  getPRDiff,
  prComment,
  listOpenPRs,
  qualityPR,
} from "../github";
import path from "path";
import { repositoryForProject } from "../projectRepository";
import { inProject } from "../githubAccount";
import { reviewQuality } from "./prQuality";
import { diffQueries, rankDecisions, MAX_SIMILAR, MIN_SCORE } from "./prDecisions";
import { embed } from "../embeddings";
import { jiraComment, fetchJiraIssues } from "../jira";
import {
  latestTranscript,
  readTranscript,
  readTranscriptFile,
  latestTranscriptIn,
} from "../transcripts";
import { parseJsonLoose } from "../llm";
import { scrumPrompt, testerPrompt } from "./prompts";
import { reviewSecurity } from "./securityReview";
import {decisionDb,operationsDb} from "@/lib/workspaceDb";
import {requireProjectId} from "@/lib/projectScope";
import { extractScrumTickets, normalizeScrumTicket } from "./scrumDecisionMemory";

import { jestEvidence, formatOutcomeContext, type Candidate } from "./testOutcomes";

interface RunOutcome {
  candidate?: Candidate;
  result: unknown;
  jira_ref: string | null;
  pr_ref: string | null;
}

/**
 * A single append-only log for a run, persisted to agent_runs.log on every
 * write so the detail page can poll and render the run live. Both the phase
 * markers (from the runner) and the CLI transcript share this buffer,
 * so they interleave in the order they actually happened.
 */
function makeLogger(projectId:number|null,runId: number) {
  const db = operationsDb();
  // Provider callbacks cannot await writes. Serialize updates and keep only the
  // latest pending snapshot per field when PostgreSQL is slower than the stream.
  const pending=new Map<"log"|"tests_json"|"steps_json",string>();
  let writing:Promise<void>|undefined;
  function progress(field:"log"|"tests_json"|"steps_json",value:string){
    pending.set(field,value);
    writing??=Promise.resolve().then(async()=>{
      while(pending.size){
        const [key,text]=pending.entries().next().value!;
        pending.delete(key);
        try{await db.progress(projectId,runId,key,text);}
        catch{console.warn("[tacit] run progress unavailable");}
      }
      writing=undefined;
    });
  }
  let buf = "";
  const persist = () => {
    try {
      progress("log",buf);
    } catch {
      /* ignore */
    }
  };
  return {
    progress,
    flush:()=>writing,
    /** A high-level step marker (rendered as a heading in the UI). */
    phase(s: string) {
      buf += `\n■ ${s}\n`;
      persist();
    },
    /** A raw log line. */
    line(s: string) {
      buf += s.endsWith("\n") ? s : s + "\n";
      persist();
    },
    /** Append without forcing a trailing newline (used by the CLI streamer). */
    append(s: string) {
      buf += s;
      persist();
    },
    text() {
      return buf;
    },
  };
}
type RunLogger = ReturnType<typeof makeLogger>;

type TestStatus = "pending" | "running" | "pass" | "fail";
interface TestCase {
  name: string;
  status: TestStatus;
  detail?: string;
}

/** Strip jest timing suffixes / bullets and normalize a test name for matching. */
function cleanTestName(s: string): string {
  return String(s)
    .replace(/\s*\(\d+\s*ms\)\s*$/i, "")
    .replace(/^[-•*\s]+/, "")
    .trim();
}
function normName(s: string): string {
  return cleanTestName(s).toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

/**
 * Tracks individual test cases for the Tester agent so the UI can render each as
 * a live pass/fail card. The agent emits TEST_PLAN / TEST_RESULT markers; jest's
 * own ✓/✗ output is parsed as a safety net (updating existing cards only).
 */
function makeTestTracker(progress:RunLogger["progress"]) {
  const tests: TestCase[] = [];
  const persist = () => {
    try {
      progress("tests_json",JSON.stringify(tests));
    } catch {
      /* ignore */
    }
  };
  const find = (name: string): TestCase | undefined => {
    const n = normName(name);
    if (!n) return undefined;
    return (
      tests.find((t) => normName(t.name) === n) ||
      tests.find((t) => {
        const tn = normName(t.name);
        return tn.includes(n) || n.includes(tn);
      })
    );
  };
  return {
    evidence: jestEvidence(),
    plan(names: unknown[]) {
      for (const raw of names) {
        const name = cleanTestName(
          typeof raw === "string" ? raw : (raw as { name?: string })?.name || ""
        );
        if (name && !find(name)) tests.push({ name, status: "pending" });
      }
      persist();
    },
    result(name: string, status: TestStatus, detail?: string) {
      let t = find(name);
      if (!t) {
        t = { name: cleanTestName(name), status };
        tests.push(t);
      }
      t.status = status;
      if (detail) t.detail = String(detail).slice(0, 200);
      persist();
    },
    running(name: string) {
      const t = find(name);
      if (t && t.status === "pending") {
        t.status = "running";
        persist();
      }
    },
    /** Scan the agent's own text for TEST_PLAN / TEST_START / TEST_RESULT markers. */
    scanText(text: string) {
      for (const raw of text.split("\n")) {
        const line = raw.trim();
        const plan = line.match(/^TEST_PLAN:\s*(\[.*\])\s*$/i);
        if (plan) {
          try {
            const arr = JSON.parse(plan[1]);
            if (Array.isArray(arr)) this.plan(arr);
          } catch {
            /* ignore */
          }
          continue;
        }
        const start = line.match(/^TEST_START:\s*(.+)$/i);
        if (start) {
          this.running(start[1].replace(/^["']|["']$/g, ""));
          continue;
        }
        const res = line.match(/^TEST_RESULT:\s*(\{.*\})\s*$/i);
        if (res) {
          try {
            const o = JSON.parse(res[1]);
            if (o?.name && o?.status)
              this.result(o.name, o.status === "pass" ? "pass" : "fail", o.detail);
          } catch {
            /* ignore */
          }
        }
      }
    },
    /** Safety net: map jest ✓/✗ lines onto existing planned cards. */
    scanJest(text: string) {
      for (const raw of text.split("\n")) {
        const line = raw.trim();
        let m = line.match(/^[✓✔√]\s+(.+)$/);
        if (m) {
          const t = find(m[1]);
          if (t && (t.status === "pending" || t.status === "running"))
            this.result(t.name, "pass");
          continue;
        }
        m = line.match(/^[✗✕×]\s+(.+)$/);
        if (m) {
          const t = find(m[1]);
          if (t && (t.status === "pending" || t.status === "running"))
            this.result(t.name, "fail");
        }
      }
    },
    /** Any still-unresolved cards can't stay pending once the run ends. */
    finalize(fallback: TestStatus) {
      let changed = false;
      for (const t of tests) {
        if (t.status === "pending" || t.status === "running") {
          t.status = fallback;
          changed = true;
        }
      }
      if (changed) persist();
    },
  };
}

type StepStatus = "running" | "done" | "fail" | "skipped" | "info";
interface StepCard {
  id: string;
  label: string;
  status: StepStatus;
  detail?: string;
  tone?: "green" | "red" | "amber" | "blue" | "gray";
}

/**
 * Tracks structured progress cards for the Scrum / PR-Security agents so the UI
 * can render a non-technical box view instead of the raw log. Cards upsert by id.
 */
function makeStepTracker(progress:RunLogger["progress"]) {
  const steps: StepCard[] = [];
  const persist = () => {
    try {
      progress("steps_json",JSON.stringify(steps));
    } catch {
      /* ignore */
    }
  };
  return {
    set(card: StepCard) {
      const existing = steps.find((s) => s.id === card.id);
      if (existing) Object.assign(existing, card);
      else steps.push(card);
      persist();
    },
  };
}


/** Load an agent and merge any per-run overrides into its stored config. */
async function loadAgentAndConfig(
  agentId: number,
  extra?: Record<string, unknown>
) {
  const db = operationsDb();
  const agent = await db.workerAgent(agentId);
  if (!agent) throw new Error("Agent not found");
  const config = {
    ...(agent.config ? JSON.parse(agent.config) : {}),
    ...(extra || {}),
  };
  return { agent, config };
}

/** Save the run and its queue entry together on PostgreSQL. */
async function beginRun(agent:AgentRow,config:Record<string,unknown>,trigger:string):Promise<number> {
  if(usingPostgres()){
    const project=requireProjectId(agent.project_id);
    const repo=await repositoryForProject(project);
    return jobs().enqueue(project,agent.id,trigger,JSON.stringify(config),repo??null);
  }
  const run=await operationsDb().begin(agent.project_id,agent.id,trigger,JSON.stringify(config));
  if(!run) throw Error("Agent unavailable");
  return run;
}

/** Execute a run and record its terminal status. */
async function doRun(
  agent: AgentRow,
  config: Record<string, unknown>,
  runId: number,
  expectedRepo?:string|null,
  checkpoint:()=>Promise<void>=async()=>{}
): Promise<void> {
  const db = operationsDb();
  const log = makeLogger(agent.project_id,runId);
  try {
    await checkpoint();
    const outcome = await execute(agent, config, log, runId,expectedRepo,checkpoint);
    if(outcome.candidate) log.line("Test evidence awaiting approval in Decisions.");
    log.phase("Done");
    await log.flush();
    await db.finish(agent.project_id,runId,"done",JSON.stringify(outcome.result)??null,outcome.jira_ref,outcome.pr_ref,outcome.candidate);
  } catch (e) {
    const msg = String((e as Error).message ?? e);
    log.phase(`Failed: ${msg}`);
    await log.flush();
    await db.finish(agent.project_id,runId,"failed",JSON.stringify({error:msg}),null,null);
  }
}

/**
 * PostgreSQL acknowledges durable submission. SQLite runs inline for local fixtures.
 */
export async function runAgent(
  agentId: number,
  trigger: "manual" | "schedule" | "scan" = "manual",
  extra?: Record<string, unknown>
): Promise<number> {
  const { agent, config } = await loadAgentAndConfig(agentId, extra);
  const runId = await beginRun(agent, config, trigger);
  if(!usingPostgres()) await doRun(agent, config, runId);
  return runId;
}

/**
 * Start a run in the background and return its id immediately, so the UI can
 * navigate to the agent's page and stream the log live via polling. Used by the
 * "Run now" endpoint and the PR watcher.
 */
export async function startAgentRun(
  agentId: number,
  trigger: "manual" | "schedule" | "watcher" = "manual",
  extra?: Record<string, unknown>
): Promise<number> {
  const { agent, config } = await loadAgentAndConfig(agentId, extra);
  const runId = await beginRun(agent, config, trigger);
  if(usingPostgres()) return runId;
  doRun(agent, config, runId).catch((e) =>
    console.error(`[tacit] agent ${agentId} run ${runId} failed`, e)
  );
  return runId;
}

function jobs(){
  const pool=primaryPool();
  return agentQueue(pool,pinned(pool));
}

export async function executeQueuedJob(job:Job){
  const queue=jobs();
  const store=operationsDb();
  const agent=await store.agent(job.project,job.agent);
  if(!await queue.start(job)) return;
  const beat=setInterval(()=>{
    queue.heartbeat(job).then(ok=>{
      if(!ok) clearInterval(beat);
    }).catch(()=>console.warn("[tacit] agent heartbeat unavailable"));
  },20000);
  try{
    if(!agent) throw Error("Queued agent unavailable");
    await doRun(agent,JSON.parse(job.input),job.run,job.repo,()=>queue.checkpoint(job));
  }catch{
    await store.finish(job.project,job.run,"failed",JSON.stringify({error:"Worker interrupted. Check external actions before running again."}),null,null);
  }finally{clearInterval(beat);}
}

async function loadDecisionContext(agent: AgentRow, keys: string[], log: RunLogger) {
  if (agent.project_id == null || !keys.length) return [];
  const decisions = await decisionDb().memory(requireProjectId(agent.project_id),keys);
  if (decisions.length) {
    log.line(`Loaded ${decisions.length} saved project decision(s) for context.`);
  }
  return decisions;
}

/** Decisions named by ticket first, then the closest ones by meaning. */
async function loadPRDecisions(agent: AgentRow, pr: {title: string; branch: string; diff: string}, log: RunLogger) {
  // Ticket keys come from the title and branch only. Diff text cannot name a ticket.
  const named = await loadDecisionContext(agent, extractScrumTickets(`${pr.title}\n${pr.branch}`), log);
  if (agent.project_id == null) return named;
  const project = requireProjectId(agent.project_id);
  const seen = new Set(named.map(m => m.entry.id));
  const tips = (await decisionDb().tips(project)).filter(d => !seen.has(d.id));
  if (!tips.length) return named;
  let ranked;
  try {
    ranked = await rankDecisions(tips, diffQueries(pr.title, pr.diff), embed);
  } catch {
    log.line("Could not compare the diff with saved decisions. Only decisions linked by ticket were checked.");
    return named;
  }
  const close = ranked.filter(r => r.score >= MIN_SCORE).slice(0, MAX_SIMILAR);
  const similar = await decisionDb().current(project, close.map(r => r.id));
  if (similar.length) log.line(`Found ${similar.length} possibly related decision(s) from the diff.`);
  return [...named, ...similar];
}

async function execute(
  agent: AgentRow,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  config: any,
  log: RunLogger,
  runId: number,
  expectedRepo:string|null|undefined,
  checkpoint:()=>Promise<void>
): Promise<RunOutcome> {
  const repo = await repositoryForProject(agent.project_id);
  if (!repo || !agent.project_id) throw new Error("No GitHub repository assigned. Check project Settings.");
  if(expectedRepo!==undefined && repo!==expectedRepo) throw Error("Project repository changed while queued. Start a new run.");
  if(expectedRepo!==undefined){
    const provider=process.env.AGENT_PROVIDER??"claude";
    if(agent.type==="pr_quality"&&provider==="claude"){
      if(!process.env.GOOGLE_API_KEY?.trim()) throw Error("Missing GOOGLE_API_KEY for Gemini");
    }else{
      log.phase("Checking "+provider+" account");
      await preflight(provider);
    }
  }
  if(hosted() && !runsHosted(agent.type)) throw Error("This agent runs only on your own computer.");
  await checkpoint();
  return inProject(agent.project_id, repo, () => executeInRepository(agent, config, log, runId, repo,checkpoint));
}

async function executeInRepository(
  agent: AgentRow,
  config: Parameters<typeof execute>[1],
  log: RunLogger,
  runId: number,
  repo: string,
  checkpoint:()=>Promise<void>
): Promise<RunOutcome> {
  const store=operationsDb();
  await store.progress(agent.project_id,runId,"github_repo",repo);
  const project=agent.project_id==null?undefined:await store.jira(agent.project_id);
  const jira={baseUrl:project?.jira_base_url,email:project?.jira_email,token:agent.project_id==null?project?.jira_token:openToken(agent.project_id,project?.jira_token)};
  const alone=postsAlone(config);
  const history=async(keys:string[])=>agent.project_id==null||!keys.length?"":formatOutcomeContext(await store.approved(agent.project_id,keys));
  await validateRepository(repo);
  await checkpoint();
  log.line(`GitHub repository: ${repo}`);
  switch (agent.type) {
    case "scrum": {
      // Folder-watch model: the agent is bound to a folder; a run processes one
      // transcript (config.transcriptName, set by the scan) from that folder.
      const folder = config.folder
        ? path.resolve(process.cwd(), String(config.folder))
        : null;
      const t = folder
        ? config.transcriptName
          ? readTranscriptFile(path.join(folder, config.transcriptName))
          : latestTranscriptIn(folder)
        : config.transcriptName
          ? readTranscript(config.transcriptName)
          : latestTranscript();
      if (!t) throw new Error("No transcript found in the watched folder.");
      const steps = makeStepTracker(log.progress);
      log.phase(`Reading standup transcript "${t.name}"`);

      // Token filter: only touch tickets actually mentioned in the transcript.
      const keys = extractScrumTickets(t.text);
      if (!keys.length)
        throw new Error(
          "No ticket keys (e.g. CRM360-12) mentioned in the transcript."
        );
      log.line(`Detected ${keys.length} ticket(s): ${keys.join(", ")}`);
      for (const k of keys)
        steps.set({ id: k, label: k, status: "running", detail: "analyzing…" });

      const savedDecisions = await loadDecisionContext(agent, keys, log);

      // Fetch just those tickets for grounding context (not the whole board).
      const projectKey =
        keys[0].slice(0, keys[0].lastIndexOf("-")) || keys[0];
      let tickets: { key: string; text: string }[] = keys.map((k) => ({
        key: k,
        text: "",
      }));
      try {
        log.phase("Fetching the mentioned tickets from Jira");
        const issues = await fetchJiraIssues(projectKey,jira);
        tickets = keys.map((k) => {
          const f = issues.find((i) => i.source_id === k);
          return { key: k, text: f ? `${f.title}\n${f.content}` : "" };
        });
      } catch {
        log.line("  (couldn't reach Jira for ticket context; using keys only)");
      }

      const workdir = await prepareWorkdir(config.branch || "main", repo);
      try {
        log.phase("Cross-checking the standup against the repo");
        const prompt = await history(keys) + scrumPrompt({
          transcript: t.text,
          transcriptName: t.name,
          tickets,
          savedDecisions,
        });
        await checkpoint();
        const result = await runAgentProvider(prompt, workdir, log);
        const parsed = extractJson(result);
        const updates: { ticketKey?: string; comment?: string }[] = Array.isArray(
          parsed?.updates
        )
          ? parsed.updates
          : [];
        const posted: string[] = [];
        const ready: {key:string;comment:string}[] = [];
        const updatedKeys = new Set<string>();
        const mentionedKeys = new Set(keys);
        for (const u of updates) {
          const key = String(u?.ticketKey || "").trim().toUpperCase();
          const comment = String(u?.comment || "").trim();
          if (!key || !comment) continue;
          if (!mentionedKeys.has(key)) {
            log.line("  Skipped an update for a Jira ticket absent from the transcript.");
            continue;
          }
          updatedKeys.add(key);
          await checkpoint();
          if (alone) log.phase(`Posting update to ${key}`);
          const summary = String(
            (u as { summary?: string })?.summary || "Update posted"
          ).slice(0, 140);
          if (!alone) {
            ready.push({ key, comment });
            steps.set({ id: key, label: key, status: "info", detail: summary + ". Not posted yet.", tone: "blue" });
            continue;
          }
          try {
            await jiraComment(key, comment,jira);
            posted.push(key);
            steps.set({ id: key, label: key, status: "done", detail: summary, tone: "green" });
          } catch (e) {
            log.line(`  ✖ failed to comment on ${key}: ${(e as Error).message}`);
            steps.set({ id: key, label: key, status: "fail", detail: (e as Error).message, tone: "red" });
          }
        }
        // Tickets mentioned but not updated (nothing new to report).
        for (const k of keys)
          if (!updatedKeys.has(k))
            steps.set({ id: k, label: k, status: "skipped", detail: "No update needed", tone: "gray" });

        await checkpoint();
        const proposed = agent.project_id == null ? [] : await store.queue( agent.project_id, runId, t, keys, parsed?.decisions
        );
        for (const title of proposed) {
          log.line(`Awaiting human approval: ${title}`);
          steps.set({ id: `decision:${title}`, label: title, status: "done",
            detail: "Proposed for review in Decisions", tone: "blue" });
        }
        const out = structuredResult(parsed, result);
        delete out.decisionsRecorded;
        out.decisionsProposed = proposed.length;
        if (ready.length) out.pending = { kind: "jira", items: ready } satisfies Pending;
        return {
          result: out,
          jira_ref: posted.join(", ") || null,
          pr_ref: null,
        };
      } finally {
        cleanupWorkdir(workdir);
      }
    }

    case "tester": {
      const inputKey = String(config.ticketKey || "").trim();
      const normalized = normalizeScrumTicket(inputKey);
      const ticketKey = normalized ?? inputKey;
      const branch = String(config.branch || "").trim();
      if (!ticketKey || !branch)
        throw new Error("Tester agent needs both branch and ticketKey.");
      const projectKey =
        ticketKey.slice(0, ticketKey.lastIndexOf("-")) || ticketKey;
      let ticketText = ticketKey;
      log.phase(`Fetching ticket ${ticketKey} from Jira`);
      try {
        const issues = await fetchJiraIssues(projectKey,jira);
        const found = issues.find((i) => i.source_id === ticketKey);
        if (found) ticketText = `${found.title}\n\n${found.content}`;
      } catch {
        log.line("  (couldn't reach Jira; testing against the ticket key only)");
      }
      log.phase(`Cloning branch ${branch}`);
      const workdir = await prepareWorkdir(branch, repo);
      const tracker = makeTestTracker(log.progress);
      try {
        log.phase("Generating and running tests for the ticket");
        const keys = normalized ? [normalized] : [];
        const savedDecisions = await loadDecisionContext(agent, keys, log);
        const prompt = await history(keys) +
          testerPrompt({ ticketKey, ticketText, branch, savedDecisions });
        const commit = await headSha(workdir);
        await checkpoint();
        const result = await runAgentProvider(prompt, workdir, log, tracker);
        const verified = commit !== null && commit === await headSha(workdir);
        if (!verified) log.line("Commit changed or unavailable. Skipping Jira verdict and evidence approval.");
        const parsed = extractJson(result);
        const comment = resolveComment(parsed, result);
        // Resolve any card the agent left hanging, based on the overall verdict.
        tracker.finalize(parsed?.verdict === "pass" ? "pass" : "fail");
        let jira_ref: string | null = null;
        let pending: Pending | undefined;
        if (comment && verified && !alone) pending = { kind: "jira", items: [{ key: ticketKey, comment }] };
        else if (comment && verified) {
          log.phase(`Posting verdict to ${ticketKey}`);
          await checkpoint();
          await jiraComment(ticketKey, comment,jira);
          jira_ref = ticketKey;
        }
        const evidence = tracker.evidence.read(parsed?.verdict);
        const candidate = verified && normalized && evidence && agent.project_id != null
          ? { ...evidence, branch, ticket: normalized, repo, commit } : undefined;
        return {
          candidate,
          result: { ...structuredResult(parsed, result), testOutcomeProposed: Boolean(candidate), ...(pending ? { pending } : {}) },
          jira_ref,
          pr_ref: null,
        };
      } finally {
        cleanupWorkdir(workdir);
      }
    }

    case "pr_quality": {
      // Set TACIT_PR_QUALITY_DECISIONS=off and restart the worker to disable this.
      const enabled = (process.env.TACIT_PR_QUALITY_DECISIONS ?? "on").toLowerCase() !== "off";
      return reviewQuality(repo, config, message => log.phase(message), checkpoint,
        enabled ? pr => loadPRDecisions(agent, pr, log) : undefined);
    }
    case "pr_security": {
      const baseBranch = String(
        config.baseBranch || config.branch || "main"
      ).trim();
      let prNumber = Number(config.prNumber) || 0;

      log.phase(`Looking for open PRs targeting "${baseBranch}"`);
      const prs = await listOpenPRs(repo);
      let selected = prs.find((pr) => pr.number === prNumber);
      if (!prNumber) {
        const matching = prs.filter((p) => (p.baseRefName || "") === baseBranch);
        if (!matching.length)
          throw new Error(`No open pull request targeting "${baseBranch}".`);
        // Newest PR (highest number) if several target the branch.
        selected = matching.reduce((a, b) => (b.number > a.number ? b : a));
        prNumber = selected.number;
        log.line(`Selected PR #${prNumber} — ${selected.title}`);
      } else {
        log.line(`Reviewing PR #${prNumber}${selected ? ` — ${selected.title}` : ""}`);
      }

      if (!selected?.headRefName) throw new Error("PR not found in the connected repository open PR list.");
      const headBranch = selected.headRefName;
      log.phase(`Fetching the diff for PR #${prNumber}`);
      const diff = await getPRDiff(prNumber, repo);
      log.phase(`Cloning PR branch ${headBranch}`);
      const workdir = await prepareWorkdir(headBranch, repo);
      try {
        log.phase("Reviewing the change for security vulnerabilities");
        // Security review follows the configured agent provider (AGENT_PROVIDER)
        // like every other agent workflow, and runs read-only (reviewOnly). Only
        // the agentic Claude path reads files from the checkout; Antigravity (and
        // any other review-only provider) reviews the inline diff with no tools,
        // so it returns a JSON result instead of planning file reads.
        const provider = process.env.AGENT_PROVIDER ?? "claude";
        // This model writes the public comment, so it gets no private project memory.
        const review = await reviewSecurity({
          prNumber,
          branch: headBranch,
          diff,
          inlineOnly: provider !== "claude",
          phase: message => log.phase(message),
          checkpoint,
          ask: async prompt => extractJson(await runAgentProvider(prompt, workdir, log, undefined, provider, true)),
        });

        // Structured finding cards for the non-technical live view.
        const steps = makeStepTracker(log.progress);
        const { findings } = review;
        if (findings.length) {
          findings.forEach((f, i) => {
            const sev = String(f?.severity || "").toLowerCase();
            const tone =
              sev === "critical" || sev === "high"
                ? "red"
                : sev === "medium"
                  ? "amber"
                  : sev === "low"
                    ? "blue"
                    : "gray";
            steps.set({
              id: `f${i}`,
              label: f?.title || `Finding ${i + 1}`,
              status: "fail",
              detail: [f?.severity ? `[${f.severity}]` : "", f?.location, f?.detail]
                .filter(Boolean)
                .join(" · "),
              tone: tone as StepCard["tone"],
            });
          });
        } else {
          steps.set({
            id: "clean",
            label: review.partial ? "Partial review" : "No vulnerabilities found",
            status: "done",
            detail: review.partial ? review.summary : "Every changed file was read.",
            tone: review.partial ? "amber" : "green",
          });
        }

        if (!alone) {
          const head = (await qualityPR(prNumber, repo)).head.sha;
          log.phase("Review ready. Read it, then post it from here.");
          return { result: { ...review, pending: { kind: "github", pr: prNumber, comment: review.comment, head } satisfies Pending }, jira_ref: null, pr_ref: null };
        }
        log.phase(`Posting the security review to PR #${prNumber}`);
        await checkpoint();
        await prComment(prNumber, review.comment, repo);
        return { result: review, jira_ref: null, pr_ref: String(prNumber) };
      } finally {
        cleanupWorkdir(workdir);
      }
    }

    default:
      throw new Error(`Unknown agent type: ${agent.type}`);
  }
}

/**
 * Extract the agent's final JSON object via brace-matching (string-aware), so a
 * "comment" field containing markdown code fences (```) doesn't break parsing.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function extractJson(text: string): any {
  // Prefer the object right after a ```json fence; else the first '{'.
  let start = text.indexOf("{");
  const fence = text.search(/```json/i);
  if (fence >= 0) {
    const after = text.indexOf("{", fence);
    if (after >= 0) start = after;
  }
  if (start < 0) return null;

  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === "\\") esc = true;
      else if (ch === '"') inStr = false;
    } else if (ch === '"') inStr = true;
    else if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) {
        const candidate = text.slice(start, i + 1);
        try {
          return JSON.parse(candidate);
        } catch {
          try {
            return parseJsonLoose(candidate);
          } catch {
            return null;
          }
        }
      }
    }
  }
  return null;
}

/** The comment to post: the structured field if present, else the raw report. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function resolveComment(parsed: any, raw: string): string {
  return parsed?.comment ? String(parsed.comment) : raw.trim();
}

/** A structured result for the UI: parsed JSON, or a summary wrapping the raw text. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function structuredResult(parsed: any, raw: string): any {
  if (parsed) return parsed;
  const firstLine = (raw.split("\n").find((l) => l.trim()) || "").slice(0, 160);
  return { summary: firstLine, comment: raw.trim() };
}
