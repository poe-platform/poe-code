import assert from "node:assert/strict";
import test from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { bcCommands } from "../../src/commands/bc/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled bc recovers from lexical and runtime errors through the shell", async t => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/calculations.bc", new TextEncoder().encode("1\n@\n2\n"));
  const shell = new Shell({ fs }).use(bcCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec("bc /calculations.bc", {
    stdin: "x=7\nx=8; missing(); x=9\nx\n",
  });
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, "1\n2\n8\n");
  assert.equal(result.stderr, "/calculations.bc 2: illegal character: @\nbc: Runtime error (func=(main)): Function missing not defined.\n");
});
