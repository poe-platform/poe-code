import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { Shell } from "../src/shell/index.js";
import { seqCommands } from "../src/commands/seq/index.js";

test("bundled seq preserves GNU endpoint correction with field padding", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(seqCommands({ limits: { maxChunkBytes: 7 } }));
  try {
    for (const [script, stdout] of [
      ["LC_ALL=C seq -f '%-6.1f' 0.1 0.2 0.9", "0.1   \n0.3   \n0.5   \n0.7   \n"],
      ["LC_ALL=C seq -f '%6.1f' 0.1 0.2 0.9", "   0.1\n   0.3\n   0.5\n   0.7\n   0.9\n"],
      ["LC_ALL=C seq -f '%-6.1f' 0 .25 1", "0.0   \n0.2   \n0.5   \n0.8   \n1.0   \n"],
    ]) {
      const result = await shell.exec(script!);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, stdout);
    }
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
