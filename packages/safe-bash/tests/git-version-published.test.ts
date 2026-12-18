import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { Shell, gitCommands } from "../src/index.js";

test("bundled git accepts the short version option without a repository", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(gitCommands());
  try {
    const version = await shell.exec("git --version");
    assert.equal(version.exitCode, 0, version.stderr);
    assert.equal(version.stderr, "");
    assert.ok(version.stdout.startsWith("git version "));
    const short = await shell.exec("git -v");
    assert.equal(short.exitCode, 0, short.stderr);
    assert.equal(short.stderr, "");
    assert.equal(short.stdout, version.stdout);
    const unknown = await shell.exec("git not-a-command");
    assert.equal(unknown.exitCode, 1);
    assert.equal(unknown.stdout, "");
    assert.equal(unknown.stderr, "git: 'not-a-command' is not a git command.\n");
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
