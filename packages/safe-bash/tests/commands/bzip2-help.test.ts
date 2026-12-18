import assert from "node:assert/strict";
import test from "node:test";
import { bzip2Commands } from "../../src/commands/bzip2/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";

test("bundled bzip2 help leaves redirected stdout empty", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(bzip2Commands());
  t.after(() => shell.dispose());
  const result = await shell.exec("bzip2 --help --bad > /archive.bz2");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "");
  assert.ok(result.stderr.startsWith("Usage: bzip2 "));
  assert.equal((await readFuseFile(fs, "/archive.bz2")).length, 0);
});
