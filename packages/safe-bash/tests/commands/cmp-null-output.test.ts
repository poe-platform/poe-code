import assert from "node:assert/strict";
import test from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { cmpCommands } from "../../src/commands/cmp/index.js";

test("bundled cmp uses known sizes with null redirection", async t => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/left", Buffer.from("a"));
  await writeFuseFile(fs, "/right", Buffer.from("ab"));
  const shell = new Shell({ fs }).use(cmpCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec("cmp /left /right > /dev/null");
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "");
  const limited = await shell.exec("cmp -n1 /left /right > /dev/null");
  assert.equal(limited.exitCode, 0, limited.stderr);
});
