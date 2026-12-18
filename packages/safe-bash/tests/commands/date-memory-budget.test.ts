import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createDateCommand } from "../../src/commands/date/index.js";

test("bundled date rejects line memory before decoding or writing", async t => {
  const reason = { denied: true };
  const values = createCommandArguments(["-f", "-", "+%s"]);
  const decode = t.mock.method(TextDecoder.prototype, "decode");
  let attempts = 0;
  await assert.rejects(async () => createDateCommand().execute({
    command: "date", args: values.args, argumentValues: values, cwd: "/", env: {},
    fs: createMemoryFuseFileSystem(), stdin: toByteSource("@0\n@1\n"),
    stdout: { async write() { assert.fail("output before line admission"); } },
    stderr: { async write() { assert.fail("diagnostic before line admission"); } },
    signal: new AbortController().signal,
    memoryBudget: { reserve() { attempts++; throw reason; } },
  }), error => error === reason);
  assert.equal(attempts, 1);
  assert.equal(decode.mock.callCount(), 0);
});
