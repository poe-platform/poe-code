import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell-entry.js";
import { getconfCommands } from "../../src/commands/getconf/index.js";

test("bundled getconf preserves pathname traversal through the shell", async t => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/target/child", { recursive: true });
  await writeFuseFile(fs, "/target/only", new Uint8Array());
  await symlinkFusePath(fs, "/target/child", "/link");
  const shell = new Shell({ fs }).use(getconfCommands());
  t.after(() => shell.dispose());

  const missing = await shell.exec("getconf LINK_MAX /missing/..");
  assert.equal(missing.exitCode, 3);
  assert.equal(missing.stdout, "");
  assert.equal(missing.stderr, "getconf: pathconf: /missing/..: No such file or directory\n");

  const empty = await shell.exec('getconf NAME_MAX ""');
  assert.equal(empty.exitCode, 3);
  assert.equal(empty.stdout, "");
  assert.equal(empty.stderr, "getconf: pathconf: : No such file or directory\n");

  const linked = await shell.exec("getconf NAME_MAX /link/../only");
  assert.equal(linked.exitCode, 0);
  assert.equal(linked.stdout, "255\n");
  assert.equal(linked.stderr, "");
});
