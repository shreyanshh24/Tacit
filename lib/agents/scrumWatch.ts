// Daily Scrum folder-watch. A Scrum agent is bound to a transcripts folder; a
// scan finds transcripts not yet processed and creates ONE run per new file
// under that same agent. Runs are processed sequentially in the background so we
// never spawn many `claude -p` processes at once.

import path from "path";
import {operationsDb} from "../workspaceDb";
import { runAgent } from "./runner";
import {usingPostgres} from "../databaseMode";
import { listTranscriptsIn } from "../transcripts";

export const DEFAULT_SCRUM_FOLDER = "data/crm360/01_Meeting_Transcripts";

/** Resolve a scrum agent's watched folder to an absolute path. */
export function scrumFolder(config: Record<string, unknown>): string {
  return path.resolve(
    process.cwd(),
    String(config.folder || DEFAULT_SCRUM_FOLDER)
  );
}

/** Transcript filenames already processed by this agent (from run inputs). */
async function processedFiles(agentId: number) {
  const runs=await operationsDb().inputs(agentId);
  const set = new Set<string>();
  for (const r of runs) {
    try {
      const inp = r.input ? JSON.parse(r.input) : {};
      if (inp.transcriptName) set.add(String(inp.transcriptName));
    } catch {
      /* ignore */
    }
  }
  return set;
}

/**
 * Scan a scrum agent's folder for new transcripts and queue one run per new
 * file. Returns immediately with the queued filenames; runs execute in the
 * background, one at a time.
 */
export async function scanScrumFolder(agentId:number,trigger:"schedule"|"scan"="scan") {
  const agent=await operationsDb().workerAgent(agentId);
  if (!agent || agent.type !== "scrum") return { queued: 0, files: [] };

  const config = agent.config ? JSON.parse(agent.config) : {};
  const folder = scrumFolder(config);
  const done = await processedFiles(agentId);
  const fresh = listTranscriptsIn(folder)
    .map((f) => f.name)
    .filter((name) => !done.has(name));

  if(usingPostgres()){
    // Acknowledge only after all submissions are durable. The queue enforces order.
    for(const name of fresh) await runAgent(agentId,trigger,{transcriptName:name});
    return {queued:fresh.length,files:fresh};
  }
  // SQLite still executes each transcript inline.
  (async () => {
    for (const name of fresh) {
      try {
        await runAgent(agentId, trigger, { transcriptName: name });
      } catch (e) {
        console.error(`[tacit] scrum run for ${name} failed`, e);
      }
    }
  })();

  return { queued: fresh.length, files: fresh };
}
