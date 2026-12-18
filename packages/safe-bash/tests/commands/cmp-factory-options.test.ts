import assert from "node:assert/strict";
import test from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { cmpCommands } from "../../src/commands/cmp/index.js";

test("bundled cmp retains its validated block size after caller mutation", async t => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/left", Buffer.from("a"));
  await writeFuseFile(fs, "/right", Buffer.from("b"));
  const options = { comparisonBlockBytes: 4 };
  const shell = new Shell({ fs }).use(cmpCommands(options));
  t.after(() => shell.dispose());
  options.comparisonBlockBytes = 0;
  const result = await shell.exec("cmp /left /right");
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "/left /right differ: char 1, line 1\n");
  assert.equal(result.stderr, "");
});
