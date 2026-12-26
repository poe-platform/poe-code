import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell, gitCommands } from "../src/index.js";

test("bundled git rejects unsupported initialization and exposes porcelain blame", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(gitCommands());
  try {
    const rejected = await shell.exec("git init --object-format=sha512");
    assert.equal(rejected.exitCode, 128);
    assert.match(rejected.stderr, /unsupported object format/);
    const initialized = await shell.exec("git init --initial-branch=topic && git symbolic-ref HEAD");
    assert.equal(initialized.exitCode, 0, initialized.stderr);
    assert.ok(initialized.stdout.endsWith("refs/heads/topic\n"));
    await writeFuseFile(fs, "/file", new TextEncoder().encode("one\n"));
    const committed = await shell.exec("git add file && git -c user.name=Tester -c user.email=test@example.com commit -m base");
    assert.equal(committed.exitCode, 0, committed.stderr);
    const blamed = await shell.exec("git blame --line-porcelain file");
    assert.equal(blamed.exitCode, 0, blamed.stderr);
    assert.match(blamed.stdout, /author Tester\n/);
    assert.ok(blamed.stdout.endsWith("filename file\n\tone\n"));
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
