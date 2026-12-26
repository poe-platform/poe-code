import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, mkdirFusePath, readFuseFile } from "@poe-code/safe-fs/core";
import { Shell, gitCommands } from "../src/index.js";

test("bundled git filters refs before the count limit and redirects the selected names", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/repo");
  const shell = new Shell({ fs, cwd: "/repo" }).use(gitCommands());
  try {
    const setup = await shell.exec("git init -b main && git config user.name Audit && git config user.email audit@example.invalid && git commit --allow-empty -q -m root && git branch old && git tag base && git commit --allow-empty -q -m tip && git tag light && git tag -a release -m Release");
    assert.equal(setup.exitCode, 0, setup.stderr);
    const tag = await readFuseFile(fs, "/repo/.git/refs/tags/release");
    const result = await shell.exec("git for-each-ref --contains=HEAD --points-at=HEAD --count=1 --format='%(refname:short)' refs/tags > selected");
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "", ""]);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/repo/selected")), "light\n");
    const empty = await shell.exec("git for-each-ref --no-merged=HEAD");
    assert.deepEqual([empty.exitCode, empty.stdout, empty.stderr], [0, "", ""]);
    assert.deepEqual(await readFuseFile(fs, "/repo/.git/refs/tags/release"), tag);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
