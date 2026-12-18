import assert from "node:assert/strict";
import test from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { cmpCommands } from "../../src/commands/cmp/index.js";

test("bundled cmp rejects overflowing stdin skips even with a zero byte limit", async t => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/left", new Uint8Array());
  const shell = new Shell({ fs }).use(cmpCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec("cmp -n0 -i0:1Y /left -");
  assert.equal(result.exitCode, 2);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "cmp: -: Value too large to be stored in data type\n");
});
