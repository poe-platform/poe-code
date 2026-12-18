import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { Shell, ghCommands } from "../src/index.js";

test("bundled gh maps issue close reasons and rejects invalid values before comments", async () => {
  const fs = createMemoryFuseFileSystem();
  const bodies: unknown[] = [];
  const shell = new Shell({ fs }).use(ghCommands({ http: async request => {
    assert.equal(request.method, "PATCH");
    assert.equal(request.url, "https://api.github.com/repos/owner/repo/issues/1");
    bodies.push(JSON.parse(new TextDecoder().decode(request.body)));
    return { status: 200, headers: {}, body: new TextEncoder().encode("{}") };
  } }));
  try {
    const invalid = await shell.exec('gh issue close 1 -R owner/repo --reason invalid --comment Closing');
    assert.equal(invalid.exitCode, 1);
    assert.ok(invalid.stderr.includes('must be "completed" or "not planned"'), invalid.stderr);
    assert.deepEqual(bodies, []);
    const valid = await shell.exec('gh issue close 1 -R owner/repo --reason "not planned"');
    assert.equal(valid.exitCode, 0, valid.stderr);
    assert.deepEqual(bodies, [{ state: "closed", state_reason: "not_planned" }]);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
