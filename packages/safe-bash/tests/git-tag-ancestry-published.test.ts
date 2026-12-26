import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, mkdirFusePath, readFuseFile } from "@poe-code/safe-fs/core";
import { Shell, gitCommands } from "../src/index.js";

test("bundled git composes tag ancestry filters with shell redirection", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/repo");
  const shell = new Shell({ fs, cwd: "/repo" }).use(gitCommands());
  try {
    const setup = await shell.exec("git init -b main && git config user.name Audit && git config user.email audit@example.invalid && git commit --allow-empty -q -m first && git tag -a before -m Before && git commit --allow-empty -q -m second && git tag after");
    assert.equal(setup.exitCode, 0, setup.stderr);
    const result = await shell.exec("git tag --merged=HEAD~1 > merged && git tag --no-merged HEAD~1 && git tag --no-contains HEAD && git tag --no-merged HEAD");
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "after\nbefore\n", ""]);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/repo/merged")), "before\n");
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
