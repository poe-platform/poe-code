import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, mkdirFusePath, readFuseFile } from "@poe-code/safe-fs/core";
import { Shell, gitCommands } from "../src/index.js";

test("bundled git names preserve merge commit identities through shell substitution", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/repo");
  const shell = new Shell({ fs, cwd: "/repo" }).use(gitCommands());
  try {
    const setup = await shell.exec("git init -b main && git commit --allow-empty -qm root && git branch feature && git commit --allow-empty -qm second && git tag -a v1 -m second && git commit --allow-empty -qm third && git switch -q feature && git commit --allow-empty -qm side && git switch -q main && git merge --no-ff -m merge feature");
    assert.equal(setup.exitCode, 0, setup.stderr);
    const head = await readFuseFile(fs, "/repo/.git/refs/heads/main");
    for (const rev of ["HEAD^", "v1^{}", "HEAD^2", "HEAD~3"]) {
      const expected = await shell.exec(`git rev-parse '${rev}'`);
      assert.deepEqual([expected.exitCode, expected.stderr], [0, ""]);
      const result = await shell.exec(`git rev-parse "$(git name-rev --name-only '${rev}')" > resolved`);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "", ""]);
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/repo/resolved")), expected.stdout, rev);
    }
    assert.deepEqual(await readFuseFile(fs, "/repo/.git/refs/heads/main"), head);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
