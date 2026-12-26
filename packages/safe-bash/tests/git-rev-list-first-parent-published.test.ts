import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, mkdirFusePath, readFuseFile } from "@poe-code/safe-fs/core";
import { Shell, gitCommands } from "../src/index.js";

test("bundled git redirects first-parent counts and reversed history", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/repo");
  const shell = new Shell({ fs, cwd: "/repo" }).use(gitCommands());
  try {
    const setup = await shell.exec("git init -b main && git commit --allow-empty -qm root && git branch feature && git commit --allow-empty -qm main && git switch -q feature && git commit --allow-empty -qm side && git switch -q main && git merge --no-ff -m merge feature");
    assert.equal(setup.exitCode, 0, setup.stderr);
    const head = await readFuseFile(fs, "/repo/.git/refs/heads/main");
    const result = await shell.exec("git rev-list --count --first-parent HEAD > count && git rev-list --first-parent --reverse HEAD > history && git rev-list --count HEAD");
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "4\n", ""]);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/repo/count")), "3\n");
    const expected = await shell.exec("git rev-parse HEAD~2 && git rev-parse HEAD~1 && git rev-parse HEAD");
    assert.deepEqual([expected.exitCode, expected.stderr], [0, ""]);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/repo/history")), expected.stdout);
    assert.deepEqual(await readFuseFile(fs, "/repo/.git/refs/heads/main"), head);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
