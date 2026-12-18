import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createIdCommand } from "../src/commands/id/index.js";
import type { CommandContext } from "../src/contracts/index.js";

test("bundled id admits memory and retires each output record", async () => {
  const fs = createMemoryFuseFileSystem();
  const reason = new RangeError("owning memory budget exhausted");
  const context: CommandContext = {
    command: "id", args: ["-u", "root", "daemon"], cwd: "/", env: {}, fs,
    signal: new AbortController().signal,
    stdin: { [Symbol.asyncIterator](): AsyncIterator<Uint8Array> { return assert.fail("id must not read stdin"); } },
    stdout: { async write() { assert.fail("rejected admission must prevent output"); } },
    stderr: { async write() { assert.fail("memory rejection must propagate unchanged"); } },
    memoryBudget: { reserve() { throw reason; } },
  };
  try {
    await assert.rejects(async () => createIdCommand().execute(context), error => error === reason);
    let live = 0;
    const writes: string[] = [];
    assert.deepEqual(await createIdCommand().execute({ ...context,
      memoryBudget: { reserve(bytes) {
        live += bytes;
        return () => { live -= bytes; };
      } },
      stdout: { async write(bytes) {
        assert.ok(live > 0);
        writes.push(new TextDecoder().decode(bytes));
      } },
    }), { exitCode: 0 });
    assert.deepEqual(writes, ["0\n", "1\n"]);
    assert.equal(live, 0);
  } finally {
    await fs.destroy();
  }
});
