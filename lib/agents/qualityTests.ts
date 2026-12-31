import { execFile } from "node:child_process";
import { existsSync, readFileSync, readdirSync, lstatSync } from "node:fs";
import {sandboxTests} from "./qualitySandbox";
import path from "node:path";
import { parseReport } from "./testOutcomes";

export function testCandidates(cwd: string) {
  const files: string[] = [];
  function visit(dir: string) {
    for (const entry of readdirSync(path.join(cwd, dir), { withFileTypes: true })) {
      if (files.length >= 500) return;
      if (entry.name.startsWith(".") || entry.name === "node_modules" ||
          !/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(entry.name)) continue;
      const name = dir + entry.name;
      if (entry.isDirectory()) visit(name + "/");
      if (entry.isFile() && /\.(test|spec)\.[cm]?[jt]s$/.test(name)) files.push(name);
    }
  }
  visit("");
  return files;
}

// No shell, PR-supplied scripts, application environment or model-generated flags.
function execute(cwd: string, args: string[]) {
  const env: NodeJS.ProcessEnv = { CI: "true", NODE_ENV: "test" };
  for (const key of ["PATH","SystemRoot","TEMP","TMP","TMPDIR","ComSpec","PATHEXT"])
    if (process.env[key]) env[key] = process.env[key];
  return new Promise<{code:number; output:string}>((resolve,reject) => {
    execFile(process.execPath, args, { cwd, env, timeout: 90000, maxBuffer: 4_000_000,
      windowsHide: true, killSignal: "SIGKILL" }, (err, output) => {
      if (err && err.code !== 1) reject(new Error("Local test process failed or timed out."));
      else resolve({code: err ? 1 : 0, output});
    });
  });
}

export async function runQualityTests(cwd: string, files: string[]) {
  const mode=process.env.TACIT_QUALITY_RUNTIME??"docker";
  if(mode!=="local"&&mode!=="docker") throw Error("Invalid TACIT_QUALITY_RUNTIME");
  const pkg = path.join(cwd,"package.json");
  if(mode==="docker"){
    const stat=lstatSync(pkg,{throwIfNoEntry:false});
    if(stat && (!stat.isFile() || stat.nlink!==1 || stat.size>16*1024*1024))
      throw Error("Unsupported package manifest");
  }
  const manifest = existsSync(pkg) ? JSON.parse(readFileSync(pkg,"utf8")) : {};
  if(mode==="docker" && manifest.workspaces) throw Error("Sandbox does not support npm workspaces");
  const deps = {...manifest.dependencies,...manifest.devDependencies};
  const installRequired = Object.keys(deps).length > 0 || (mode==="docker" && Boolean(manifest.optionalDependencies || manifest.peerDependencies));
  if(mode==="local" && installRequired) {
    const npm = process.env.npm_execpath;
    if (!npm || !existsSync(path.join(cwd,"package-lock.json")))
      throw new Error("Local dependencies require package-lock.json and an npm-started Tacit server.");
    const install = await execute(cwd,[npm,"ci","--ignore-scripts","--no-fund","--no-audit"]);
    if (install.code) throw new Error("Could not install locked test dependencies.");
  }
  const run = (args:string[]) => mode==="docker" ? sandboxTests(cwd,files,args,installRequired) : execute(cwd,args);
  if (deps.jest) {
    const args = ["node_modules/jest/bin/jest.js","--json","--runInBand","--silent","--runTestsByPath",...files];
    const {code,output} = await run(args);
    const report = parseReport("jest",output,code === 1);
    if (!report) throw new Error("Missing or invalid Jest report.");
    const failed = report.tests.filter(t=>t.status==="failed").length;
    const failures = report.tests.filter(t=>t.status==="failed").slice(0,5).map(t=>t.name);
    return {runner:"Jest", files, passed:report.tests.length-failed, failed, failures};
  }
  const flags = deps.tsx ? ["--experimental-test-module-mocks","--import","tsx"] : [];
  const {code,output} = await run([...flags,"--test","--test-reporter=tap",...files]);
  const counts = output.match(/^# pass (\d+)\r?\n# fail (\d+)\r?$/m);
  if (!counts || /^# (?:cancelled|todo) [1-9]/m.test(output) ||
      Number(counts[1]) + Number(counts[2]) === 0 ||
      Boolean(Number(counts[2])) !== Boolean(code)) throw new Error("Incomplete Node test report.");
  const failures = [...output.matchAll(/^\s*not ok \d+ - (.+)$/gm)].slice(0,5).map(m=>m[1].slice(0,240));
  return {runner:"node --test", files, passed:Number(counts[1]), failed:Number(counts[2]), failures};
}
