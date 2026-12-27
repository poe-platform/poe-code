import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { prCommands } from "../src/commands/pr/index.js";

test("bundled pr resolves informational prefixes and header ambiguity", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(prCommands());
  try {
    for (const option of ["--hel", "--ver", "--v"]) {
      const result = await shell.exec(`pr ${option}`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.match(result.stdout, option === "--hel" ? /^Usage: pr / : /^pr\b/);
    }
    for (const option of ["--h", "--he"]) {
      const result = await shell.exec(`pr ${option}`);
      assert.equal(result.exitCode, 1);
      assert.match(result.stderr, /is ambiguous/);
    }
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
