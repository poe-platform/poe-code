import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { bcCommands } from "../../src/commands/bc/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled bc reads numeric stdin under a file program's control", async t => {
  const fs = createMemoryFuseFileSystem();
  const program = new TextEncoder().encode("a=read(); b=read(); a*b\n");
  await writeFuseFile(fs, "/calculator.bc", program);
  const shell = new Shell({ fs }).use(bcCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec("bc /calculator.bc", { stdin: "6\n7\n2+2\n" });
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, "42\n4\n");
  assert.equal(result.stderr, "");
  assert.deepEqual(await readFuseFile(fs, "/calculator.bc"), program);
});
