import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, mkdirFusePath, statFusePath, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell, agentCommands, gitCommands } from "../src/index.js";

test("bundled git hashes outside a repository with the standard executable mount", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/workspace");
  await writeFuseFile(fs, "/workspace/a.txt", new TextEncoder().encode("alpha\nbeta\ngamma\n"));
  const shell = new Shell({ fs, cwd: "/workspace" }).use(agentCommands()).use(gitCommands());
  try {
    const result = await shell.exec("git hash-object a.txt");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "85c30401ce288f253613cb07ee32e62128089caa\n");
    assert.equal(result.stderr, "");
    const executable = await shell.exec("test -x /usr/bin/[");
    assert.equal(executable.exitCode, 0, executable.stderr);
    await assert.rejects(statFusePath(fs, "/workspace/.git"));
    await assert.rejects(statFusePath(fs, "/usr/bin/["));
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});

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
