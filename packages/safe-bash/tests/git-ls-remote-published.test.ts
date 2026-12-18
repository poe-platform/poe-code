import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell, gitCommands } from "../src/index.js";

test("bundled git ls-remote reports only the requested repository", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(gitCommands());
  try {
    const setup = await shell.exec("git init -b main /local && git init -b other /remote");
    assert.equal(setup.exitCode, 0, setup.stderr);
    const localOid = "a".repeat(40);
    const remoteOid = "b".repeat(40);
    await writeFuseFile(fs, "/local/.git/refs/heads/main", new TextEncoder().encode(`${localOid}\n`));
    await writeFuseFile(fs, "/remote/.git/refs/heads/other", new TextEncoder().encode(`${remoteOid}\n`));
    const missing = await shell.exec("git -C /local ls-remote missing-remote");
    assert.equal(missing.exitCode, 128, missing.stderr);
    assert.equal(missing.stdout, "");
    const remote = await shell.exec("git -C /local ls-remote /remote");
    assert.equal(remote.exitCode, 0, remote.stderr);
    assert.equal(remote.stdout, `${remoteOid}\tHEAD\n${remoteOid}\trefs/heads/other\n`);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
