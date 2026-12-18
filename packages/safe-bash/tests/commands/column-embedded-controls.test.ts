import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { columnCommands } from "../../src/commands/column/index.js";

test("bundled column preserves embedded carriage returns in default fields", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(columnCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec("column -J -N A,B,C", { stdin: "a\rb c\n" });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.deepEqual(JSON.parse(result.stdout), { table: [{ a: "a\rb", b: "c", c: null }] });
  assert.equal(result.stdout.includes("\r"), false);
});
