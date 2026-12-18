import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createGitHubBackend } from "safe-bash-command-gh";
import { Shell, ghCommands } from "../src/index.js";
import { createGhCommand, evalSyncGh } from "../src/commands/gh/index.js";

test("bundled gh enforces alias depth before mutation and executes exact-depth aliases once", async () => {
  const fs = createMemoryFuseFileSystem();
  const backend = createGitHubBackend();
  const repo = backend.getOrCreateRepo("owner", "repo");
  backend.config.aliases.a = "b";
  backend.config.aliases.b = "issue create -R owner/repo -t Title -b Body";
  const shell = new Shell({ fs }).use(ghCommands({ backend, limits: { maxAliasDepth: 1 } }));
  try {
    const command = createGhCommand({ backend, limits: { maxAliasDepth: 1 } });
    assert.equal(evalSyncGh(command.execute, ["a"], {}), undefined);
    assert.equal(repo.issues.size, 0);
    const rejected = await shell.exec("gh a");
    assert.equal(rejected.exitCode, 1);
    assert.equal(rejected.stdout, "");
    assert.equal(rejected.stderr, "gh: alias expansion depth limit exceeded\n");
    assert.equal(repo.issues.size, 0);
    const accepted = await shell.exec("gh b");
    assert.equal(accepted.exitCode, 0, accepted.stderr);
    assert.equal(accepted.stdout, "https://github.com/owner/repo/issues/1\n");
    assert.equal(repo.issues.size, 1);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
