import assert from "node:assert/strict";
import test from "node:test";
import { bcCommands } from "../../src/commands/bc/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled bc honors math overrides and resumes after invalid calls", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(bcCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec("bc -l", {
    stdin: "define s(x) { return 7; }\ns(1)\nc()\nscale=3; l(0); c(0)\n",
  });
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, "7\n-999.000\n1.000\n");
  assert.equal(result.stderr, "bc: Runtime error (func=(main)): Function c argument count mismatch.\n");
});
