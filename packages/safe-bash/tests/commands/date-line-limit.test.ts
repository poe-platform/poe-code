import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts";
import { createDateCommand } from "../../src/commands/date/index.js";

test("bundled date rejects an incomplete oversized line before pulling its suffix", async () => {
  const values = createCommandArguments(["-f", "-", "+%s"]);
  let pulls = 0, closed = false;
  const source = async function* () {
    try {
      for (const chunk of ["        ", "        ", "@0\n"]) {
        pulls++;
        yield new TextEncoder().encode(chunk);
      }
    } finally { closed = true; }
  };
  await assert.rejects(Promise.resolve(createDateCommand({ limits: { maxArgumentBytes: 8 } }).execute({
    command: "date", args: values.args, argumentValues: values, cwd: "/", env: {},
    fs: createMemoryFuseFileSystem(), stdin: source(), signal: new AbortController().signal,
    stdout: { async write() { assert.fail("output before line admission"); } },
    stderr: { async write() { assert.fail("diagnostic before line admission"); } },
  })), { code: "EFBIG" });
  assert.equal(pulls, 2);
  assert.equal(closed, true);
});
