import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, FsError, toByteSource, type CommandContext } from "safe-bash-contracts";
import { command, emit, settings } from "./time-env/shared.js";

for (const value of ["visible\n", Uint8Array.of(0xff, 10)]) {
 test(`shared output reports a write failure for ${typeof value}`, async () => {
  const argumentValues = createCommandArguments([]);
  let stderr = "";
  let writes = 0;
  const context: CommandContext = {
   command: "test", args: argumentValues.args, argumentValues, cwd: "/", env: {},
   fs: createMemoryFuseFileSystem(), stdin: toByteSource(""), signal: new AbortController().signal,
   stdout: { async write() { writes++; throw new FsError("EIO", { message: "write failed" }); } },
   stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  };
  const configuration = settings({});
  const definition = command("test", configuration, async context => {
   await emit(context, value, configuration.limits, 2);
   return 0;
  });
  assert.equal((await definition.execute(context)).exitCode, 2);
  assert.equal(stderr, "test: write error: EIO: write failed\n");
  assert.equal(writes, 1);
  const failure = new Error("keep the existing caller contract");
  context.stdout.write = async () => { throw failure; };
  await assert.rejects(emit(context, value, configuration.limits), error => error === failure);
 });
}
