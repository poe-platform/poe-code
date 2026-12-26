import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, mkdirFusePath, readFuseFile } from "@poe-code/safe-fs/core";
import { Shell, gitCommands } from "../src/index.js";

test("bundled git preserves annotated show formatting through shell redirection", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/repo");
  const shell = new Shell({ fs, cwd: "/repo" }).use(gitCommands());
  try {
    const setup = await shell.exec("git init -b main && git config user.name Audit && git config user.email audit@example.invalid && git commit --allow-empty -q -m initial && git tag -a v1 -m 'Version one'");
    assert.equal(setup.exitCode, 0, setup.stderr);
    const head = new TextDecoder().decode(await readFuseFile(fs, "/repo/.git/refs/heads/main")).trim();
    const result = await shell.exec("git show --no-patch '--format=%H|%s' v1 > description && git show --no-patch --format=oneline v1");
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, `tag v1\n\nVersion one\n${head} initial\n`, ""]);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/repo/description")), `tag v1\nTagger: Audit <audit@example.invalid>\n\nVersion one\n${head}|initial\n`);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
