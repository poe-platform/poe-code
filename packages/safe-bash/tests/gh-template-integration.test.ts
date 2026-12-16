import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { Shell, ghCommands } from "../src/index.js";

test("bundled gh formats API data and rejects unknown template functions", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(ghCommands({ http: async request => {
    assert.equal(request.method, "GET");
    return { status: 200, headers: {}, body: new TextEncoder().encode('{"title":"Fix","date":"2024-02-03T16:05:06Z"}') };
  } }));
  try {
    const result = await shell.exec(`gh api repos/owner/repo --template '{{printf "%s|%s" .title (timefmt "2006-01-02" .date)}}'`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, 'Fix|2024-02-03\n');
    assert.equal(result.stderr, '');
    const invalid = await shell.exec(`gh api repos/owner/repo --template '{{unknown .title}}'`);
    assert.equal(invalid.exitCode, 1);
    assert.equal(invalid.stdout, '');
    assert.ok(invalid.stderr.includes('function "unknown" not defined'), invalid.stderr);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
