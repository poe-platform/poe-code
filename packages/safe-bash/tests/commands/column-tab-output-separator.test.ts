import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { columnCommands } from "../../src/commands/column/index.js";

test("bundled column accepts a literal tab separator through shell arguments", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(columnCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec("column -t -o $'\\t' -R 2", { stdin: "a 1\nb 22\n" });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "a\t 1\nb\t22\n");
  assert.equal(result.stderr, "");
});
