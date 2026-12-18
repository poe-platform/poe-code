import assert from "node:assert/strict";
import test from "node:test";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { awkCommands } from "../../src/commands/awk/index.js";

test("published awk evaluates asynchronous array subscripts once through the shell", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(awkCommands());
  try {
    const result = await shell.exec("awk 'BEGIN { a[length(++x)] = 1; print x }'");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "1\n");
    assert.equal(result.stderr, "");
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
