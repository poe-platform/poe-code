import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createGitHubBackend } from "safe-bash-command-gh";
import { Shell, ghCommands } from "../src/index.js";

test("bundled gh rejects invalid values before changing offline state", async () => {
  const fs = createMemoryFuseFileSystem();
  const backend = createGitHubBackend();
  const shell = new Shell({ fs }).use(ghCommands({ backend }));
  try {
    for (const command of [
      "gh issue list -R octocat/flags --limit 12garbage",
      "gh pr create -R octocat/flags -t Title --draft=garbage",
    ]) {
      const result = await shell.exec(command);
      assert.equal(result.exitCode, 1, command);
      assert.equal(result.stdout, "");
      assert.ok(result.stderr.includes("invalid value"), result.stderr);
    }
    assert.equal(backend.getOrCreateRepo("octocat", "flags").pullRequests.size, 0);
    const valid = await shell.exec("gh issue list -R octocat/flags --limit 12 --json number");
    assert.equal(valid.exitCode, 0, valid.stderr);
    assert.equal(valid.stdout, "[]\n");
    assert.equal(valid.stderr, "");
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});

test("bundled gh rejects unknown API flags before sending HTTP", async () => {
  const fs = createMemoryFuseFileSystem();
  let requests = 0;
  const shell = new Shell({ fs }).use(ghCommands({ http: async () => {
    requests++;
    return { status: 200, headers: {}, body: new TextEncoder().encode('{"ok":true}') };
  } }));
  try {
    const invalid = await shell.exec("gh api items -f title=Title --unknown=value");
    assert.equal(invalid.exitCode, 1);
    assert.equal(invalid.stdout, "");
    assert.ok(invalid.stderr.includes("unknown flag: --unknown"), invalid.stderr);
    assert.equal(requests, 0);
    const valid = await shell.exec("gh api items --include=false");
    assert.equal(valid.exitCode, 0, valid.stderr);
    assert.equal(valid.stdout, '{"ok":true}');
    assert.equal(valid.stderr, "");
    assert.equal(requests, 1);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
