import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { diffCommands } from "../../src/commands/diff/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled diff accepts binary I/O without forcing text", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(diffCommands());
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  await writeFuseFile(fs, "/left", new TextEncoder().encode("same\r\n"));
  await writeFuseFile(fs, "/right", new TextEncoder().encode("same\r\n"));
  const same = await shell.exec("diff --binary /left /right");
  assert.equal(same.exitCode, 0, same.stderr);
  assert.equal(same.stdout, "");
  assert.equal(same.stderr, "");
  await writeFuseFile(fs, "/right", new TextEncoder().encode("different\0\n"));
  const different = await shell.exec("diff --binary /left /right");
  assert.equal(different.exitCode, 1, different.stderr);
  assert.equal(different.stdout, "Binary files /left and /right differ\n");
  assert.equal(different.stderr, "");
});
