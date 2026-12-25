import assert from "node:assert/strict";
import { test, mock } from "node:test";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";

test("GitHub access checks require matching repository identity and readable contents", async () => {
  let identity = "acme/atlas";
  let blocked = false;
  const calls: string[][] = [];
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const spawn = mock.method(require("node:child_process"), "spawn", (_exe: string, args: string[]) => {
    calls.push(args);
    const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough() });
    queueMicrotask(() => {
      if (args[1] === "repos/acme/atlas") child.stdout.write(JSON.stringify({full_name:identity}));
      else child.stdout.write("[]");
      if (blocked) child.stderr.write("private CLI diagnostic");
      child.emit("close", blocked && args.some(a => a.includes("branches")) ? 1 : 0);
    });
    return child;
  });
  try {
    const { validateRepository } = await import("../lib/github");
    await validateRepository("acme/atlas");
    assert.equal(calls.length, 2);
    identity = "other/renamed";
    await assert.rejects(validateRepository("acme/atlas"), /access/i);
    identity = "Acme/Atlas";
    blocked = true;
    await assert.rejects(validateRepository("acme/atlas"), error => {
      assert.doesNotMatch(String(error), /private CLI/);
      return true;
    });
    const { listBranches } = await import("../lib/github");
    await assert.rejects(listBranches("acme/atlas"), /branch/i);
  } finally { spawn.mock.restore(); }
});
