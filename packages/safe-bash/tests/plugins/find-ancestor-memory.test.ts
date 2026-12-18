import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath } from "@poe-code/safe-fs/runtime-core";
import { createFindCommand } from "../../src/commands/find/index.js";

for (const deny of [false, true]) {
  test(`bundled find admits and retires ancestor memory: denied=${deny}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await mkdirFusePath(fs, "/d/d/d", { recursive: true });
    const reason = new Error("ancestor memory exhausted");
    let live = 0, peak = 0;
    const task = Promise.resolve(createFindCommand().execute({
      command: "find", args: ["/d", "-false"], cwd: "/", env: {}, fs,
      signal: new AbortController().signal,
      memoryBudget: { reserve(bytes) {
        if (deny && live > 0) throw reason;
        live += bytes;
        peak = Math.max(peak, live);
        return () => { live -= bytes; };
      } },
      stdin: { [Symbol.asyncIterator]() { return { async next(): Promise<IteratorResult<Uint8Array>> { assert.fail("unexpected stdin read"); } }; } },
      stdout: { async write() { assert.fail("unexpected output"); } },
      stderr: { async write() { assert.fail("unexpected diagnostic"); } },
    }));
    if (deny) await assert.rejects(task, error => error === reason);
    else assert.equal((await task).exitCode, 0);
    assert.ok(peak > 0, "traversal must reserve working memory");
    assert.equal(live, 0, "all traversal reservations must retire");
  });
}
