import { spawn, execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { cpSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { once } from "node:events";

// Build a clean copy so neither next build nor the scheduler touches local data.
const dir = mkdtempSync(join(tmpdir(), "tacit-browser-"));
const token = randomBytes(32).toString("hex");
const env = { NODE_ENV: "production", NEXT_TELEMETRY_DISABLED: "1",
  GOOGLE_CLIENT_ID: "browser-fixture", TEST_SESSION: token };
for (const [key,value] of Object.entries(process.env)) {
  if (/^(path|systemroot|windir|comspec|temp|tmp|tmpdir|home|userprofile|appdata|localappdata|pathext)$/i.test(key)) env[key] = value;
}
const options = {cwd:dir, env, stdio:"inherit"};
const next = resolve("node_modules/next/dist/bin/next");
let server;
try {
  for (const file of ["app","lib","components","public","instrumentation.ts","next.config.ts",
    "postcss.config.mjs","package.json","tsconfig.json"]) {
    cpSync(file,join(dir,file),{recursive:true});
  }
  symlinkSync(resolve("node_modules"),join(dir,"node_modules"),"junction");
  execFileSync(process.execPath,[next,"build","--webpack"],options);
  execFileSync(process.execPath,["--import","tsx",resolve("e2e/seed.mjs")],options);
  const socket = createServer();
  socket.listen(0,"127.0.0.1");
  await once(socket,"listening");
  const {port} = socket.address();
  await new Promise(done=>socket.close(done));
  const url = "http://127.0.0.1:"+port;
  server = spawn(process.execPath,[next,"start","-H","127.0.0.1","-p",String(port)],options);
  for (let i=0;i<100;i++) {
    if (server.exitCode !== null || i===99) throw new Error("Test server failed to start");
    if (await fetch(url).then(r=>r.ok).catch(()=>false)) break;
    await new Promise(done=>setTimeout(done,200));
  }
  const tests = spawn(process.execPath,[resolve("node_modules/@playwright/test/cli.js"),"test",
    "--config=e2e/playwright.config.ts",...process.argv.slice(2)],{
    stdio:"inherit",env:{...env, TEST_URL:url, CI:process.env.CI}
  });
  process.exitCode = (await once(tests,"exit"))[0] ?? 1;
} finally {
  if (server && server.exitCode === null) {
    const closed = once(server,"exit");
    server.kill();
    await closed;
  }
  rmSync(dir,{recursive:true,force:true,maxRetries:5});
}
