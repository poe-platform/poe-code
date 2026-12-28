import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { Shell } from "../src/shell/index.js";
import { nodeCommands } from "../src/commands/node/index.js";

test("bundled node evaluates once and prints with combined print and eval selectors", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(nodeCommands());
  try {
    for (const selectors of ["-pe", "-p -e", "--print --eval"]) {
      const result = await shell.exec(`node ${selectors} 'console.log("once"), ({count:2}).count'`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, "once\n2\n");
    }
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
