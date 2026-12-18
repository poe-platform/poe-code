import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCalCommand } from "../../src/commands/cal/index.js";
import { createBytePipe, createCommandArguments } from "../../src/contracts/index.js";

test("bundled cal honors the caller budget between months without signal registration", async (t) => {
  const reason = { budget: "exhausted" };
  const write = t.mock.fn(async (_bytes: Uint8Array) => {});
  let checks = 0;
  await assert.rejects(async () => createCalCommand().execute({
    command: "cal", args: createCommandArguments(["-n", "2", "9", "2026"]).args,
    cwd: "/", env: {}, fs: createMemoryFuseFileSystem(),
    stdin: createBytePipe().readable, stdout: { write }, stderr: { write },
    signal: new AbortController().signal,
    checkBudget() {
      if (++checks === 3) throw reason;
    },
  }), error => error === reason);
  assert.equal(checks, 3);
  assert.equal(write.mock.callCount(), 0);
});
