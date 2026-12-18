import assert from "node:assert/strict";
import test from "node:test";
import { createColCommand } from "../../src/commands/col/index.js";
import { createCommandArguments } from "../../src/contracts/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";

test("bundled col charges line-count parsing before displaying help", async () => {
  let stdout = "", stderr = "";
  const result = await createColCommand({ limits: { maxSteps: 1 } }).execute({
    command: "col", args: createCommandArguments(["-l", "0".repeat(8192) + "1", "--help"]).args,
    cwd: "/", env: {}, fs: createMemoryFuseFileSystem(), signal: new AbortController().signal,
    stdin: { [Symbol.asyncIterator]() { assert.fail("numeric parsing must not read stdin"); } },
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.equal(result.exitCode, 1);
  assert.equal(stdout, "");
  assert.match(stderr, /step limit exceeded/u);
});
