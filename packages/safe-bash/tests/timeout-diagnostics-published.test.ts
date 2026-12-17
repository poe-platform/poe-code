import assert from "node:assert/strict";
import { test } from "node:test";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { timeoutCommands } from "../src/commands/timeout/index.js";

test("bundled timeout exposes help and actionable argument errors", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(timeoutCommands());
  try {
    const help = await shell.exec("timeout --help");
    assert.equal(help.exitCode, 0);
    assert.equal(help.stderr, "");
    assert.ok(help.stdout.includes("--preserve-status"));
    assert.ok(help.stdout.includes("Exit status:"));
    assert.ok(help.stdout.includes("AbortSignal"));

    const invalid = await shell.exec("timeout bad child");
    assert.equal(invalid.exitCode, 125);
    assert.equal(invalid.stdout, "");
    assert.equal(invalid.stderr, "timeout: invalid time interval ‘bad’\nTry 'timeout --help' for more information.\n");
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
