import { createServer } from "node:http";
import { monitorEventLoopDelay } from "node:perf_hooks";
import { setTimeout as delay } from "node:timers/promises";

// Isolate scan and queueing costs from generation, auth and browser rendering.
export async function measureHttpLoad(scan: () => unknown, callers: number, repeats: number) {
  const scans: number[] = [], requests: number[] = [], rounds: number[] = [];
  const histogram = monitorEventLoopDelay({ resolution: 5 });
  const server = createServer(async (_req, res) => {
    const start = performance.now();
    try {
      await scan();
      scans.push(performance.now() - start);
      res.writeHead(204).end();
    } catch {
      res.writeHead(500).end();
    }
  });
  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("No loopback port");
    const request = async () => {
      const start = performance.now();
      const response = await fetch(`http://127.0.0.1:${address.port}/`);
      if (!response.ok) throw new Error("Benchmark scan failed");
      requests.push(performance.now() - start);
    };
    histogram.enable();
    await delay(12);
    for (let i = 0; i < repeats; i++) {
      const start = performance.now();
      await Promise.all(Array.from({ length: callers }, request));
      rounds.push(performance.now() - start);
    }
    await delay(10);
    return { scans, requests, rounds, eventLoopDelayP95Ms: histogram.percentile(95) / 1e6 };
  } finally {
    histogram.disable();
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
}
