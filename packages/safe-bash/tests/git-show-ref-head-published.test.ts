import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, mkdirFusePath, readFuseFile } from "@poe-code/safe-fs/core";
import { Shell, gitCommands } from "../src/index.js";

test("bundled git redirects HEAD and preserves quiet success with no matching refs", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/repo");
  const shell = new Shell({ fs, cwd: "/repo" }).use(gitCommands());
  try {
    const setup = await shell.exec("git init -b main && git -c user.name=Audit -c user.email=audit@example.invalid commit --allow-empty -q -m initial");
    assert.equal(setup.exitCode, 0, setup.stderr);
    const head = new TextDecoder().decode(await readFuseFile(fs, "/repo/.git/refs/heads/main")).trim();
    const result = await shell.exec("git show-ref --head --hash absent > head && git show-ref --head --quiet absent");
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "", ""]);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/repo/head")), `${head}\n`);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
