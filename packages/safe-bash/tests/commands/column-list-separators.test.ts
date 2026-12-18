import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { columnCommands } from "../../src/commands/column/index.js";

test("bundled column ignores list separators and still rejects table selectors", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(columnCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec("column -x -s, -o '|'", { stdin: "a,b\nc,d\n" });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "a,b\tc,d\n");
  assert.equal(result.stderr, "");
  const invalid = await shell.exec("column -s, -R 1", { stdin: "a,b\n" });
  assert.equal(invalid.exitCode, 1);
  assert.ok(invalid.stderr.includes("table options require -t/--table"), invalid.stderr);
});
