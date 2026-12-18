import assert from "node:assert/strict";
import test from "node:test";
import { createCommandArguments, CommandRegistry } from "../../src/contracts/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { createEnvsubstCommand } from "../../src/commands/envsubst/index.js";

test("published envsubst cancels a large expansion from a two-byte template", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const controller = new AbortController();
  const reason = new Error("cancel replacement expansion");
  const args = createCommandArguments([]);
  const command = createEnvsubstCommand();
  assert.equal(new CommandRegistry([command]).has("envsubst"), true);
  const cancellation = setImmediate(() => controller.abort(reason));
  t.after(() => clearImmediate(cancellation));
  await assert.rejects(Promise.resolve(command.execute({
    command: "envsubst", args: args.args, argumentValues: args,
    cwd: "/", env: { A: "x".repeat(12288) }, fs, signal: controller.signal,
    stdin: { async *[Symbol.asyncIterator]() { yield Buffer.from("$A"); } },
    stdout: { async write() { assert.fail("stdout must remain empty"); } },
    stderr: { async write() { assert.fail("stderr must remain empty"); } },
  })), error => error === reason);
});
