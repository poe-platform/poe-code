import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { exprCommands } from "../../src/commands/expr/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled expr preserves POSIX bracket results and shell status", async context => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(exprCommands());
  context.after(async () => { await shell.dispose(); await fs.destroy(); });
  const result = await shell.exec("export LC_ALL=en_US.utf8; expr a : '[[.a.]]'; expr a : '[[=a=]]'; expr ê : '[é-ê]'; expr é : '[[:alpha:]]'; expr b : '[a-z]'; expr 1 : '[[:alpha:]]'");
  assert.deepEqual([result.exitCode, result.stdout, result.stderr], [1, "1\n1\n1\n1\n1\n0\n", ""]);
});
