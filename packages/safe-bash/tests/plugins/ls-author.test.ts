import assert from "node:assert/strict";
import test from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { lsCommands } from "../../src/commands/ls/index.js";

test("bundled ls adds the author column through the shell", async t => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/file", new Uint8Array());
  const shell = new Shell({ fs, env: { TZ: "UTC" } }).use(lsCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec("ls -n --author --time-style=+X /file");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "-rw-rw-rw- 1 0 0 0 0 X /file\n");
});
