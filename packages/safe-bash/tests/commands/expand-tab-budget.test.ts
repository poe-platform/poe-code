import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { createExpandCommand } from "../../src/commands/expand/index.js";

test("published expand admits tab parsing against the configured work budget", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  let stderr = "", reads = 0;
  const result = await createExpandCommand({ limits: { maxSteps: 1 } }).execute({
    command: "expand", args: ["-t" + Array.from({ length: 256 }, (_, index) => index + 1).join(",")],
    cwd: "/", env: {}, fs, signal: new AbortController().signal,
    stdin: { [Symbol.asyncIterator]() {
      return { async next() { reads++; return { done: true, value: undefined }; } };
    } },
    stdout: { async write() { assert.fail("stdout must remain empty"); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.equal(result.exitCode, 1);
  assert.equal(reads, 0);
  assert.match(stderr, /step limit exceeded/u);
});
