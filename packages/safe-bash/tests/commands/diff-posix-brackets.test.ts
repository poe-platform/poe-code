import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { diffCommands } from "../../src/commands/diff/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled diff accepts POSIX collating symbols and equivalence classes", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(diffCommands());
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  const left = new TextEncoder().encode("a\n"), right = new TextEncoder().encode("aa\n");
  await writeFuseFile(fs, "/left", left);
  await writeFuseFile(fs, "/right", right);
  const result = await shell.exec("LC_ALL=C diff -I '^[[.a.]]*$' /left /right; LC_ALL=C diff -I '^[[=a=]]*$' /left /right");
  assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "", ""]);
  assert.deepEqual(await readFuseFile(fs, "/left"), left);
  assert.deepEqual(await readFuseFile(fs, "/right"), right);
});
