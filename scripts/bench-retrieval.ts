import { execFileSync } from "node:child_process";
import Database from "better-sqlite3";
import { findScrumDecisionMemory } from "../lib/agents/scrumDecisionMemory";
import { openSqliteFixture } from "../tests/sqliteFixture";
import { checkLookup, latencyStats, seedScale } from "./scrumBenchmark";

const sizes = [1000, 10000, 100000];
const mib = (bytes: number) => +(bytes / 1048576).toFixed(2);

function measure(relationships: number, strategy: "json" | "indexed") {
  const fixture = openSqliteFixture();
  try {
    const { db } = fixture;
    seedScale(db, relationships);
    const count = db.prepare("SELECT sum(json_array_length(source_ids)) FROM decisions").pluck().get();
    if (count !== relationships) throw new Error("Wrong fixture size");
    if (db.prepare("SELECT count(*) FROM decision_ticket_links").pluck().get() !== count)
      throw new Error("Missing ticket links");
    db.pragma("wal_checkpoint(TRUNCATE)");
    const databaseMiB = mib(Number(db.pragma("page_size",{simple:true})) *
      Number(db.pragma("page_count",{simple:true})));
    const before = process.memoryUsage.rss();
    let peak = before;
    const rows = (["PAY-4","MISS-1"] as const).map(key => {
      const lookup = (reader: Database.Database) => {
        const start = performance.now();
        const hits = findScrumDecisionMemory(reader,100,[key],strategy);
        const elapsed = performance.now() - start;
        const result = checkLookup(key,hits);
        peak = Math.max(peak,process.memoryUsage.rss());
        return {elapsed,result};
      };
      // Reopening clears SQLite's per-connection cache, not the OS file cache.
      const fresh = Array.from({length:5}, () => {
        const reader = new Database(db.name,{readonly:true});
        try { return lookup(reader).elapsed; } finally { reader.close(); }
      });
      const {result} = lookup(db);
      const warm = Array.from({length:50}, () => lookup(db).elapsed);
      const stats = latencyStats(warm);
      return { relationships, key, ...result, databaseMiB,
        freshMedianMs: +latencyStats(fresh).medianMs.toFixed(3),
        warmMedianMs: +stats.medianMs.toFixed(3), warmP95Ms: +stats.p95Ms.toFixed(3) };
    });
    return { strategy, rows, rssBeforeMiB:mib(before), sampledPeakMiB:mib(peak) };
  } finally { fixture.close(); }
}

// A dedicated process for each size prevents SQLite singleton and heap reuse.
if (process.argv[2] === "--worker") {
  const size = Number(process.argv[3]);
  if (!sizes.includes(size)) throw new Error("Unsupported benchmark size");
  const strategy = process.argv[4];
  if (strategy !== "json" && strategy !== "indexed") throw new Error("Unsupported lookup strategy");
  console.log(JSON.stringify(measure(size,strategy)));
} else {
  console.log(process.version, process.platform, process.arch);
  for (const size of sizes) {
    for (const strategy of ["json","indexed"]) {
      const output = execFileSync(process.execPath,["--import","tsx",__filename,"--worker",String(size),strategy],
        {encoding:"utf8",windowsHide:true});
      console.log(output.trim());
    }
  }
}
