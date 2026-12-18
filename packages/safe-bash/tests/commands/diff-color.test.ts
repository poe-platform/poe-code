import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { diffCommands } from "../../src/commands/diff/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled diff accepts color=none and emits plain unified output", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(diffCommands());
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  await writeFuseFile(fs, "/left", new TextEncoder().encode("old\n"));
  await writeFuseFile(fs, "/right", new TextEncoder().encode("new\n"));
  const result = await shell.exec("diff --color=none -u -Lold -Lnew /left /right");
  assert.equal(result.exitCode, 1, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "--- old\n+++ new\n@@ -1 +1 @@\n-old\n+new\n");
});
