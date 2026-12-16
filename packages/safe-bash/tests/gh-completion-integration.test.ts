import { createGitHubBackend } from "safe-bash-command-gh";
import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { Shell, standardCommands, ghCommands } from "../src/index.js";

test("bundled gh supplies native completion and command help through shell substitutions", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(standardCommands()).use(ghCommands({ backend: createGitHubBackend() }));
  try {
    const script = await shell.exec("gh completion --shell fish");
    assert.equal(script.exitCode, 0, script.stderr);
    assert.ok(script.stdout.includes("complete -c gh"));
    const candidates = await shell.exec('result=$(gh __completeNoDesc pr l); printf "%s\\n" "$result"');
    assert.equal(candidates.exitCode, 0, candidates.stderr);
    assert.equal(candidates.stdout, "list\nlock\n:4\n");
    const help = await shell.exec('result=$(gh help pr list); printf "%s\\n" "$result"');
    assert.equal(help.exitCode, 0, help.stderr);
    assert.ok(help.stdout.includes("gh pr list [flags]"));
    assert.ok(help.stdout.includes("--state"));
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
