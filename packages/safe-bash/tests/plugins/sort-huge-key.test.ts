import assert from "node:assert/strict";
import test from "node:test";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { sortCommands } from "../../src/commands/sort/index.js";

test("bundled sort accepts a field beyond UINTMAX", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem(), env: { LC_ALL: "C" } }).use(sortCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec("sort -k 18446744073709551616", { stdin: "2\n1\n" });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "1\n2\n");
});
