import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, mkdirFusePath, readFuseFile } from "@poe-code/safe-fs/core";
import { Shell, gitCommands } from "../src/index.js";

test("bundled git filters describe tags before selecting a name", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/repo");
  const shell = new Shell({ fs, cwd: "/repo" }).use(gitCommands());
  try {
    const setup = await shell.exec("git init -b main && git config user.name Audit && git config user.email audit@example.invalid && git commit --allow-empty -q -m initial && git tag -a v1 -m v1 && git commit --allow-empty -q -m next && git tag -a release -m release");
    assert.equal(setup.exitCode, 0, setup.stderr);
    const head = await readFuseFile(fs, "/repo/.git/refs/heads/main");
    const description = `v1-1-g${new TextDecoder().decode(head).slice(0, 7)}\n`;
    const matched = await shell.exec("git describe --tags --match 'v[0-9]*' > version");
    assert.deepEqual([matched.exitCode, matched.stdout, matched.stderr], [0, "", ""]);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/repo/version")), description);
    const excluded = await shell.exec("git describe --tags --exclude=release HEAD");
    assert.deepEqual([excluded.exitCode, excluded.stdout, excluded.stderr], [0, description, ""]);
    const missing = await shell.exec("git describe --tags --match='missing*'");
    assert.deepEqual([missing.exitCode, missing.stdout, missing.stderr], [128, "", "fatal: No names found, cannot describe anything.\n"]);
    const control = await shell.exec("git describe --tags HEAD");
    assert.deepEqual([control.exitCode, control.stdout, control.stderr], [0, "release\n", ""]);
    assert.deepEqual(await readFuseFile(fs, "/repo/.git/refs/heads/main"), head);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
