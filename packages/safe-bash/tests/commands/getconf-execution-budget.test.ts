import assert from "node:assert/strict";
import test from "node:test";
import { toByteSource } from "../../src/contracts/index.js";
import { createGetconfCommand, getconfCommands } from "../../src/commands/getconf/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell-entry.js";
import { ShellLimitError } from "../../src/shell/types.js";
import { registerInternalYieldCheckpoint } from "../../src/contracts/yield.js";

test("bundled getconf preserves the owning execution-budget refusal before output", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const reason = { budget: "getconf" };
  await assert.rejects(async () => createGetconfCommand({ variables: { AUDIT: "abc" } }).execute({
    command: "getconf", args: ["-a"], fs, cwd: "/", env: {},
    signal: new AbortController().signal, stdin: toByteSource(""),
    stdout: { async write() { assert.fail("budget refusal must precede stdout"); } },
    stderr: { async write() { assert.fail("budget refusal must not become a diagnostic"); } },
    checkBudget() { throw reason; },
  }), error => error === reason);
});

test("getconf configuration scans observe the shell's inherited execution budget", async t => {
  let reads = 0;
  const controller = new AbortController();
  const reason = new ShellLimitError("maxCpuMs");
  registerInternalYieldCheckpoint(controller.signal, () => { if (reads > 0) throw reason; });
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(getconfCommands({ variables: {
    get FIRST() { reads++; return "abc"; },
    get SECOND() { reads++; return "def"; },
  } }));
  t.after(() => shell.dispose());
  await assert.rejects(shell.exec("getconf -a", { signal: controller.signal }), error => error === reason);
  assert.equal(reads, 1);
});
