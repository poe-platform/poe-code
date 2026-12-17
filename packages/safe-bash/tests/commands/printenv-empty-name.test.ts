import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { timeEnvCommands } from "../../src/commands/time-env/index.js";

test("printenv rejects empty names through shell execution and command substitution", async () => {
 const shell = new Shell({
  fs: createMemoryFuseFileSystem(), env: { "": "hidden", VALUE: "visible", EMPTY: "" },
 }).use(timeEnvCommands());
 try {
  for (const script of ["printenv ''", "value=$(printenv '')"]) {
   const { stdout, stderr, exitCode } = await shell.exec(script);
   assert.deepEqual({ stdout, stderr, exitCode }, { stdout: "", stderr: "", exitCode: 1 });
  }
  const { stdout, stderr, exitCode } = await shell.exec("printenv VALUE EMPTY");
  assert.deepEqual({ stdout, stderr, exitCode }, { stdout: "visible\n\n", stderr: "", exitCode: 0 });
 } finally { await shell.dispose(); }
});
