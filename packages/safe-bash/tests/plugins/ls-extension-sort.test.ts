import assert from "node:assert/strict";
import test from "node:test";
import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { lsCommands } from "../../src/commands/ls/index.js";

test("bundled ls includes leading and trailing dots in extension sorting", async t => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/d");
  for (const name of [".z", "plain", "b.a", "z.b", "a."]) {
    await writeFuseFile(fs, `/d/${name}`, new Uint8Array());
  }
  const shell = new Shell({ fs, env: { LC_ALL: "C" } }).use(lsCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec("ls -AX /d");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "plain\na.\nb.a\nz.b\n.z\n");
});
