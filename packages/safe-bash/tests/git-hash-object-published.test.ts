import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { Shell, gitCommands } from "../src/index.js";

test("bundled git hashes and stores the requested tree type", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(gitCommands());
  try {
    const tree = await shell.exec("git hash-object -t tree --stdin");
    assert.equal(tree.exitCode, 0, tree.stderr);
    assert.equal(tree.stdout, "4b825dc642cb6eb9a060e54bf8d69288fbee4904\n");
    const stored = await shell.exec("git init && git hash-object -w -t tree --stdin && git cat-file -t 4b825dc642cb6eb9a060e54bf8d69288fbee4904");
    assert.equal(stored.exitCode, 0, stored.stderr);
    assert.ok(stored.stdout.endsWith(tree.stdout + "tree\n"));
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
