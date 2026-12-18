import assert from "node:assert/strict";
import test from "node:test";
import { createCommandArguments } from "../../src/contracts/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { createEnvsubstCommand } from "../../src/commands/envsubst/index.js";

for (const listing of [true, false]) {
  test(`published envsubst cancels during format ${listing ? "listing" : "selection"}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const controller = new AbortController();
    const reason = new Error("cancel format scanning");
    const args = createCommandArguments([...(listing ? ["-v"] : []), "$A ".repeat(4096)]);
    const cancellation = setImmediate(() => controller.abort(reason));
    t.after(() => clearImmediate(cancellation));
    await assert.rejects(Promise.resolve(createEnvsubstCommand().execute({
      command: "envsubst", args: args.args, argumentValues: args,
      cwd: "/", env: {}, fs, signal: controller.signal,
      stdin: { [Symbol.asyncIterator]() { assert.fail("stdin must remain unread"); } },
      stdout: { async write() { assert.fail("stdout must remain empty"); } },
      stderr: { async write() { assert.fail("stderr must remain empty"); } },
    })), error => error === reason);
  });
}
