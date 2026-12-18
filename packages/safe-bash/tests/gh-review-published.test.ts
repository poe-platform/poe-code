import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createGitHubBackend } from "safe-bash-command-gh";
import { Shell, ghCommands } from "../src/index.js";

test("bundled gh validates review flags before HTTP and preserves valid review bodies", async () => {
  const fs = createMemoryFuseFileSystem();
  const bodies: unknown[] = [];
  const shell = new Shell({ fs }).use(ghCommands({ http: async request => {
    assert.equal(request.method, "POST");
    assert.equal(request.url, "https://api.github.com/repos/owner/repo/pulls/1/reviews");
    bodies.push(JSON.parse(new TextDecoder().decode(request.body)));
    return { status: 200, headers: {}, body: new TextEncoder().encode("{}") };
  } }));
  try {
    const invalid = await shell.exec('gh pr review feature -R owner/repo -a -c -F /unread.txt');
    assert.equal(invalid.exitCode, 1);
    assert.ok(invalid.stderr.includes("cannot be combined"), invalid.stderr);
    assert.deepEqual(bodies, []);
    const valid = await shell.exec('gh pr review 1 -R owner/repo -r -b "Please add docs"');
    assert.equal(valid.exitCode, 0, valid.stderr);
    assert.deepEqual(bodies, [{ event: "REQUEST_CHANGES", body: "Please add docs" }]);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});

test("bundled gh rejects conflicting offline review modes without changing reviews", async () => {
  const fs = createMemoryFuseFileSystem();
  const backend = createGitHubBackend();
  const pr = backend.createPullRequest(backend.getOrCreateRepo("owner", "repo"), { title: "Review", headRefName: "feature" });
  const shell = new Shell({ fs }).use(ghCommands({ backend }));
  try {
    const result = await shell.exec(`gh pr review ${pr.number} -R owner/repo -a -r -b text`);
    assert.equal(result.exitCode, 1);
    assert.ok(result.stderr.includes("cannot be combined"), result.stderr);
    assert.deepEqual(pr.reviews, []);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
