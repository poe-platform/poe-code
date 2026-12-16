import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { exprCommands } from "../../src/commands/expr/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled expr uses locale collation for equality and preserves C byte comparisons", async context => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(exprCommands());
  context.after(async () => { await shell.dispose(); await fs.destroy(); });
  for (const [script, stdout, exitCode] of [
    ["LC_ALL=en_US.UTF-8 expr é = é", "1\n", 0],
    ["LC_ALL=en_US.UTF-8 expr é != é", "0\n", 1],
    ["LC_ALL=C expr é = é", "0\n", 1],
    ["LC_ALL=en_US.UTF-8 expr 001 = 1", "1\n", 0],
  ] as const) {
    const result = await shell.exec(script);
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [exitCode, stdout, ""], script);
  }
});
