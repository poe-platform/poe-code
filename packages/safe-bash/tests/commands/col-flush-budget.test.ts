import assert from "node:assert/strict";
import test from "node:test";
import { createColCommand } from "../../src/commands/col/index.js";
import { createCommandArguments } from "../../src/contracts/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";

test("bundled col charges retained-column ordering before emitting the complete row", async () => {
  const text = "a ".repeat(64) + "\r" + " b".repeat(64) + "\n";
  for (const maxSteps of [1024, 10000]) {
    let stdout = "", stderr = "";
    const result = await createColCommand({ limits: { maxSteps } }).execute({
      command: "col", args: createCommandArguments([]).args,
      cwd: "/", env: {}, fs: createMemoryFuseFileSystem(), signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() { yield new TextEncoder().encode(text); } },
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    if (maxSteps === 1024) {
      assert.equal(result.exitCode, 1);
      assert.match(stderr, /step limit exceeded/u);
      assert.ok(stdout.length < 129);
    } else {
      assert.equal(result.exitCode, 0);
      assert.equal(stderr, "");
      assert.equal(stdout, "ab".repeat(64) + "\n");
    }
  }
});
