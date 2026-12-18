import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { columnCommands } from "../../src/commands/column/index.js";

test("bundled column resolves last-visible after earlier hides", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(columnCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec("column -t -N A,B,C -H 3,-1", { stdin: "a b c\n" });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "A\na\n");
  assert.equal(result.stderr, "");
});
