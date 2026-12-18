import assert from "node:assert/strict";
import test from "node:test";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { awkCommands } from "../../src/commands/awk/index.js";

test("published awk enforces the program instruction limit before shell-visible output", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(awkCommands({ maxProgramInstructions: 3 }));
  try {
    const accepted = await shell.exec("awk 'BEGIN { print 1 }'");
    assert.equal(accepted.exitCode, 0, accepted.stderr);
    assert.equal(accepted.stdout, "1\n");
    const rejected = await shell.exec("awk 'BEGIN { print 1; print 2 }'");
    assert.equal(rejected.exitCode, 2);
    assert.equal(rejected.stdout, "");
    assert.match(rejected.stderr, /program instruction limit exceeded/);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
