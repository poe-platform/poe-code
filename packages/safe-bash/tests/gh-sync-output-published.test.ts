import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createGhCommand, createGitHubBackend, evalSyncGh } from "safe-bash-command-gh";
import { Shell, ghCommands } from "../src/index.js";

test("bundled gh defers capped sync output and executes mutations once", async () => {
  const fs = createMemoryFuseFileSystem();
  const backend = createGitHubBackend();
  const repo = backend.getOrCreateRepo("owner", "repo");
  const options = { backend, limits: { maxOutputBytes: 4 } };
  const command = createGhCommand(options);
  const shell = new Shell({ fs }).use(ghCommands(options));
  try {
    assert.equal(evalSyncGh(command.execute, ["--version"], {}), undefined);
    for (const script of [
      "gh --version",
      "gh repo view owner/repo --json name",
      "gh issue create -R owner/repo -t Issue -b Body",
    ]) {
      const result = await shell.exec(script);
      assert.equal(result.exitCode, 1, script);
      assert.equal(result.stdout, "", script);
      assert.equal(result.stderr, "gh: gh output byte limit exceeded\n", script);
    }
    assert.equal(repo.issues.size, 1);
    assert.equal(repo.issues.get(1)?.title, "Issue");
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
