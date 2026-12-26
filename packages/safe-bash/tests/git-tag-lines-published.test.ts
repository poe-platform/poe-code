import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, mkdirFusePath, readFuseFile } from "@poe-code/safe-fs/core";
import { Shell, gitCommands } from "../src/index.js";

test("bundled git preserves annotation lines through shell redirection", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/repo");
  const shell = new Shell({ fs, cwd: "/repo" }).use(gitCommands());
  try {
    const setup = await shell.exec("git init -b main && git -c user.name=Audit -c user.email=audit@example.invalid commit --allow-empty -q -m initial && git tag -a v1 -m 'Version one\n\nDetails line one\nDetails line two'");
    assert.equal(setup.exitCode, 0, setup.stderr);
    const result = await shell.exec("git tag -n3 > tags && git tag -n0 v1");
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "v1\n", ""]);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/repo/tags")), "v1              Version one\n    \n    Details line one\n");
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
