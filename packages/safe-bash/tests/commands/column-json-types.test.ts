import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { columnCommands } from "../../src/commands/column/index.js";

test("bundled column retains JSON types through shell redirection", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(columnCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec("column -J -C name=A,json=number -C name=B,json=boolean -C name=C,json=array-number > /table", { stdin: "42 yes 7\n" });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "");
  assert.deepEqual(JSON.parse(new TextDecoder().decode(await readFuseFile(fs, "/table"))), { table: [{ a: 42, b: true, c: ["7"] }] });
});
