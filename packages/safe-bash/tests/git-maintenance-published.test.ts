import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell, gitCommands } from "../src/index.js";

test("bundled Git maintains readable history and rejects broken connectivity", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(gitCommands());
  try {
    assert.equal((await shell.exec("git init -b main")).exitCode, 0);
    await writeFuseFile(fs, "/file", new TextEncoder().encode("hello\n"));
    const committed = await shell.exec("git add file && git -c user.name=Tester -c user.email=test@example.com commit -m first");
    assert.equal(committed.exitCode, 0, committed.stderr);
    const maintained = await shell.exec("git fsck && git gc && git repack && git show HEAD:file");
    assert.equal(maintained.exitCode, 0, maintained.stderr);
    assert.ok(maintained.stdout.endsWith("hello\n"));
    await writeFuseFile(fs, "/.git/refs/heads/main", new TextEncoder().encode("1111111111111111111111111111111111111111\n"));
    const broken = await shell.exec("git fsck");
    assert.notEqual(broken.exitCode, 0, JSON.stringify(broken));
    assert.ok(broken.stderr.includes("1111111111111111111111111111111111111111"));
    assert.equal(broken.stdout, "");
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
