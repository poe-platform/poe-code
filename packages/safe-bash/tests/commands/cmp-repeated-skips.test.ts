import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { cmpCommands } from "../../src/commands/cmp/index.js";

test("bundled cmp propagates repeated skips through the shell", async t => {
  const fs = createMemoryFuseFileSystem();
  const bytes = Buffer.from("xxabc");
  await writeFuseFile(fs, "/left", bytes);
  await writeFuseFile(fs, "/right", bytes);
  const shell = new Shell({ fs }).use(cmpCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec("cmp -i2:1 -i0 /left /right");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "");
  for (const path of ["/left", "/right"]) {
    assert.deepEqual(Buffer.from(await readFuseFile(fs, path)), bytes);
  }
});
