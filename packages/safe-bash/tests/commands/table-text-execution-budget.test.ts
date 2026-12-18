import assert from "node:assert/strict";
import test from "node:test";
import { createCommCommand } from "../../src/commands/comm/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";

test("bundled table-text commands preserve execution-budget refusal before reading", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const reason = new Error("table-text execution budget exhausted");
  let checks = 0;
  await assert.rejects(Promise.resolve(createCommCommand().execute({
    command: "comm", args: ["-", "-"], fs, cwd: "/", env: {},
    signal: new AbortController().signal,
    stdin: { async *[Symbol.asyncIterator]() {
      assert.fail("budget refusal must precede stdin");
      yield new TextEncoder().encode("a\n");
    } },
    stdout: { async write() { assert.fail("budget refusal must precede stdout"); } },
    stderr: { async write() { assert.fail("budget refusal must not become a diagnostic"); } },
    checkBudget() { checks++; throw reason; },
  })), error => error === reason);
  assert.equal(checks, 1);
});
