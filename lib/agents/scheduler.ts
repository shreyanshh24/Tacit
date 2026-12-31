// In-process cron scheduler for enabled agents. Initialized once on server boot
// (via instrumentation.ts). Uses a globalThis singleton so hot-reloads don't
// stack duplicate jobs.

import cron, { ScheduledTask } from "node-cron";
import {operationsDb} from "../workspaceDb";
import type {AgentRow} from "../db";
import { runAgent } from "./runner";
import { scanScrumFolder } from "./scrumWatch";
import { hosted } from "../hosted";

interface CronState {
  started: boolean;
  tasks: Map<number, ScheduledTask>;
}

const g = globalThis as unknown as { __tacitCron?: CronState };
if (!g.__tacitCron) g.__tacitCron = { started: false, tasks: new Map() };
const state = g.__tacitCron;

/** Register cron jobs for all enabled, scheduled agents (idempotent). */
export async function initScheduler(): Promise<void> {
  // A hosted site sleeps between requests, so timers would never fire.
  if (state.started || hosted()) return;
  state.started = true;
  try {
    const agents=await operationsDb().scheduled();
    for (const a of agents) scheduleAgent(a);
    console.log(`[tacit] scheduler started with ${agents.length} scheduled agent(s)`);
  } catch (e) {
    state.started=false;
    console.error("[tacit] scheduler init failed", e);
  }
}

/** (Re)register a single agent's cron job. */
export function scheduleAgent(a: AgentRow): void {
  if (hosted() || !a.schedule_cron || !cron.validate(a.schedule_cron)) return;
  const prev = state.tasks.get(a.id);
  if (prev) {
    prev.stop();
    state.tasks.delete(a.id);
  }
  const task = cron.schedule(a.schedule_cron, async () => {
    // Scrum agents scan their folder (one run per new transcript); others just run.
    if (a.type === "scrum") {
      try {
        await scanScrumFolder(a.id,"schedule");
      } catch (e) {
        console.error(`[tacit] scrum scan for agent ${a.id} failed`, e);
      }
    } else {
      runAgent(a.id, "schedule").catch((e) =>
        console.error(`[tacit] scheduled run for agent ${a.id} failed`, e)
      );
    }
  });
  state.tasks.set(a.id, task);
}

/** Stop a scheduled agent's job. */
export function unscheduleAgent(id: number): void {
  const t = state.tasks.get(id);
  if (t) {
    t.stop();
    state.tasks.delete(id);
  }
}
