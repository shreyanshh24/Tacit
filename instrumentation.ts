// Runs once on server startup. Boots the in-process agent cron scheduler.
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs" && process.env.TACIT_DB_MODE !== "hosted") {
    const { initScheduler } = await import("./lib/agents/scheduler");
    await initScheduler();
    const { initWatcher } = await import("./lib/agents/watcher");
    initWatcher();
  }
}
