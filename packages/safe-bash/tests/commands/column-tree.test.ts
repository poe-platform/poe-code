import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { columnCommands } from "../../src/commands/column/index.js";

test("bundled column renders named parent/child trees with hidden relationship columns", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(columnCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec("column --tree-id ID --tree-parent PARENT --tree NAME -N ID,PARENT,NAME -H ID,PARENT", {
    stdin: "1 0 A\n2 1 AA\n3 1 AB\n4 2 AAA\n5 2 AAB\n",
  });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "NAME\nA\n|-AA\n| |-AAA\n| `-AAB\n`-AB\n");
});
