import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell, gitCommands } from "../src/index.js";

test("bundled git registers a submodule URL during init", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(gitCommands());
  try {
    assert.equal((await shell.exec("git init")).exitCode, 0);
    const tree = await shell.exec(`git mktree '160000 commit ${"1".repeat(40)}\tlib'`);
    assert.equal(tree.exitCode, 0, tree.stderr);
    const index = await shell.exec(`git read-tree ${tree.stdout.trim()}`);
    assert.equal(index.exitCode, 0, index.stderr);
    await writeFuseFile(fs, "/.gitmodules", new TextEncoder().encode(
      '[submodule "library"]\npath = lib\nurl = /vendor/lib\n'
    ));
    const initialized = await shell.exec("git submodule init lib && git config --get submodule.library.url");
    assert.equal(initialized.exitCode, 0, initialized.stderr);
    assert.equal(initialized.stdout, "/vendor/lib\n");
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
