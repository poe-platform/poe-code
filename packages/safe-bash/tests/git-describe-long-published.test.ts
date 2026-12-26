import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, mkdirFusePath, readFuseFile } from "@poe-code/safe-fs/core";
import { Shell, gitCommands } from "../src/index.js";

test("bundled git preserves the long exact-tag suffix through shell redirection", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/repo");
  const shell = new Shell({ fs, cwd: "/repo" }).use(gitCommands());
  try {
    const setup = await shell.exec("git init -b main && git config user.name Audit && git config user.email audit@example.invalid && git commit --allow-empty -q -m initial && git tag -a release -m Release");
    assert.equal(setup.exitCode, 0, setup.stderr);
    const head = new TextDecoder().decode(await readFuseFile(fs, "/repo/.git/refs/heads/main")).trim();
    const result = await shell.exec("git describe --tags --long --exact-match --abbrev=10 HEAD > description && git describe --tags HEAD");
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "release\n", ""]);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/repo/description")), `release-0-g${head.slice(0, 10)}\n`);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
