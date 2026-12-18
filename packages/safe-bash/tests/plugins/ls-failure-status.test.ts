import assert from "node:assert/strict";
import test from "node:test";
import { mkdirFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { lsCommands } from "../../src/commands/ls/index.js";

test("bundled ls propagates serious loop status while retaining independent output", async t => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/d");
  await symlinkFusePath(fs, ".", "/d/loop");
  await writeFuseFile(fs, "/readable", new Uint8Array());
  const shell = new Shell({ fs }).use(lsCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec("ls -LR /d /readable");
  assert.equal(result.exitCode, 2);
  assert.equal(result.stdout, "/readable\n\n/d:\nloop\n");
  assert.ok(result.stderr.includes("ELOOP"), result.stderr);
});
