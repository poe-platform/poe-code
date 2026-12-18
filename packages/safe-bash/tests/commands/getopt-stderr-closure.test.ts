import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createGetoptCommand } from "../../src/commands/getopt/index.js";

test("bundled getopt stops before writing to a closed stderr consumer", async () => {
  const closed = new AbortController();
  const reason = new Error("stderr consumer closed");
  closed.abort(reason);
  const values = createCommandArguments(["-o", "", "--", "--bad", "--worse"]);
  let writes = 0;
  await assert.rejects(async () => createGetoptCommand().execute({
    command: "getopt", args: values.args, argumentValues: values, cwd: "/", env: {},
    fs: createMemoryFuseFileSystem(), stdin: toByteSource(""),
    stdout: { async write() { writes++; } },
    stderr: {
      async write() { writes++; },
      ownedOutput: { consumerClosed: closed.signal, async write() { writes++; } },
    },
    signal: new AbortController().signal,
  }), error => error === reason);
  assert.equal(writes, 0);
});
