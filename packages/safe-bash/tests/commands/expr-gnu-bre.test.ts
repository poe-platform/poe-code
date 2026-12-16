import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { exprCommands } from "../../src/commands/expr/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled expr supports GNU BRE escapes, captures and intervals", async context => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(exprCommands());
  context.after(async () => { await shell.dispose(); await fs.destroy(); });
  const result = await shell.exec(String.raw`export LC_ALL=C.UTF-8; expr 'abc_9!' : '\w*'; expr 'é!' : '\bé\b'; expr aa : '\(a*\)*\1'; expr aaa : 'a\{,2\}'; expr aa : '\(a\)\1'; expr aaa : '\(a*\)*\1'`);
  assert.deepEqual([result.exitCode, result.stdout, result.stderr], [1, "5\n1\na\n2\na\n\n", ""]);
});
