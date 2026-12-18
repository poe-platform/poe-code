import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createIdCommand } from "../src/commands/id/index.js";
import type { CommandContext } from "../src/contracts/index.js";

test("bundled id propagates the owning execution budget without output", async () => {
  const fs = createMemoryFuseFileSystem();
  const reason = new RangeError("owning execution budget exhausted");
  const context: CommandContext = {
    command: "id", args: ["-G", "alice"], cwd: "/", env: {}, fs,
    signal: new AbortController().signal,
    stdin: { [Symbol.asyncIterator](): AsyncIterator<Uint8Array> { return assert.fail("id must not read stdin"); } },
    stdout: { async write() { assert.fail("exhausted budget must prevent output"); } },
    stderr: { async write() { assert.fail("budget reason must propagate unchanged"); } },
    checkBudget() { throw reason; },
  };
  try {
    await assert.rejects(async () => createIdCommand().execute(context), error => error === reason);
    let stdout = "";
    assert.deepEqual(await createIdCommand({ uid: 2000 }).execute({ ...context, args: ["-u"],
      checkBudget() {},
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    }), { exitCode: 0 });
    assert.equal(stdout, "2000\n");
  } finally {
    await fs.destroy();
  }
});
