import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createDuCommand } from "../../src/commands/du/index.js";

test("bundled du refuses shared memory denial before traversal or output", async () => {
  const fs = createMemoryFuseFileSystem();
  const reason = new Error("working memory exhausted");
  let reservations = 0;
  try {
    await assert.rejects(Promise.resolve(createDuCommand().execute({
      command: "du", args: ["-bac", "tree"], cwd: "/", env: {}, fs,
      signal: new AbortController().signal,
      memoryBudget: { reserve() { reservations++; throw reason; } },
      stdin: { [Symbol.asyncIterator]() { return { async next(): Promise<IteratorResult<Uint8Array>> { assert.fail("unexpected stdin read"); } }; } },
      stdout: { async write() { assert.fail("unexpected output"); } },
      stderr: { async write() { assert.fail("unexpected diagnostic"); } },
    })), error => error === reason);
    assert.equal(reservations, 1);
  } finally { await fs.destroy(); }
});
