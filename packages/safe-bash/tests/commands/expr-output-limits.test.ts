import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { exprCommands } from "../../src/commands/expr/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled expr preserves its output cap and failure status through the shell", async context => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(exprCommands({ limits: { maxOutputBytes: 1 } }));
  context.after(async () => { await shell.dispose(); await fs.destroy(); });
  const result = await shell.exec("expr x");
  assert.deepEqual([result.exitCode, result.stdout, result.stderr], [3, "", ""]);
});
