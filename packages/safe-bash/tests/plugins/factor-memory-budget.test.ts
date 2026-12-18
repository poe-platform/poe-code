import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createFactorCommand } from "../../src/commands/factor/index.js";

test("bundled factor refuses shared memory denial before input or output", async () => {
  const fs = createMemoryFuseFileSystem();
  const reason = new Error("working memory exhausted");
  let reservations = 0;
  try {
    await assert.rejects(async () => createFactorCommand().execute({
      command: "factor", args: ["12"], cwd: "/", env: {}, fs,
      signal: new AbortController().signal,
      memoryBudget: { reserve() { reservations++; throw reason; } },
      stdin: { [Symbol.asyncIterator]() { return { async next(): Promise<IteratorResult<Uint8Array>> { assert.fail("unexpected input"); } }; } },
      stdout: { async write() { assert.fail("unexpected output"); } },
      stderr: { async write() { assert.fail("unexpected diagnostic"); } },
    }), error => error === reason);
    assert.equal(reservations, 1);
  } finally { await fs.destroy(); }
});
