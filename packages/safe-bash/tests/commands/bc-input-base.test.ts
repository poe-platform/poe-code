import assert from "node:assert/strict";
import test from "node:test";
import { bcCommands } from "../../src/commands/bc/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled bc preserves function input bases through the shell", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(bcCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec("bc", {
    stdin: "define f() { ibase=2; return 10; }; f(); ibase; 10\n",
  });
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, "10\n2\n2\n");
  assert.equal(result.stderr, "");
});
