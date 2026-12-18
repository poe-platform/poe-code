import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts";
import { createDateCommand } from "../../src/commands/date/index.js";

test("bundled date stops reading and writing when its invocation budget rejects", async () => {
  const reason = { exhausted: true };
  const argumentValues = createCommandArguments(["-f", "-", "+%s"]);
  let stdout = "", pulls = 0, closed = false;
  await assert.rejects(async () => createDateCommand().execute({
    command: "date", args: argumentValues.args, argumentValues, cwd: "/", env: {},
    fs: createMemoryFuseFileSystem(), signal: new AbortController().signal,
    stdin: { async *[Symbol.asyncIterator]() {
      try {
        for (const record of ["@0\n", "@1\n"]) { pulls++; yield new TextEncoder().encode(record); }
      } finally { closed = true; }
    } },
    stdout: { async write(bytes) { await Promise.resolve(); stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write() { assert.fail("budget failures are not diagnostics"); } },
    checkBudget() { if (stdout) throw reason; },
  }), error => error === reason);
  assert.equal(stdout, "0\n");
  assert.equal(pulls, 1);
  assert.equal(closed, true);
});
