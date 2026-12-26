import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, mkdirFusePath, readFuseFile } from "@poe-code/safe-fs/core";
import { Shell, gitCommands } from "../src/index.js";

test("bundled git redirects peeled ref fields without changing tag identities", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/repo");
  const shell = new Shell({ fs, cwd: "/repo" }).use(gitCommands());
  try {
    const setup = await shell.exec("git init -b main && git config user.name Audit && git config user.email audit@example.invalid && git commit --allow-empty -q -m initial && git tag light && git tag -a annotated -m Release");
    assert.equal(setup.exitCode, 0, setup.stderr);
    const commit = new TextDecoder().decode(await readFuseFile(fs, "/repo/.git/refs/heads/main")).trim();
    const tag = await readFuseFile(fs, "/repo/.git/refs/tags/annotated");
    const result = await shell.exec("git for-each-ref --format='%(refname:short)|%(*objectname)|%(*objecttype)' refs/tags > refs");
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "", ""]);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/repo/refs")), `annotated|${commit}|commit\nlight||\n`);
    assert.deepEqual(await readFuseFile(fs, "/repo/.git/refs/tags/annotated"), tag);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
