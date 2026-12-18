import assert from "node:assert/strict";
import test from "node:test";
import { toByteSource } from "../../src/contracts/index.js";
import { createDfCommand } from "../../src/commands/df/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";

test("bundled df preserves the owning execution-budget refusal before configured mount output", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const reason = new Error("df execution budget exhausted");
  let checks = 0;
  const command = createDfCommand({ mounts: [
    { source: "root", target: "/", fstype: "vfs", totalBytes: 8192, totalInodes: 10 },
  ] });
  await assert.rejects(Promise.resolve(command.execute({
    command: "df", args: [], fs, cwd: "/", env: {},
    signal: new AbortController().signal, stdin: toByteSource(""),
    stdout: { async write() { assert.fail("budget refusal must precede stdout"); } },
    stderr: { async write() { assert.fail("budget refusal must not become a diagnostic"); } },
    checkBudget() { checks++; throw reason; },
  })), error => error === reason);
  assert.equal(checks, 1);
});
