import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { patchCommands } from "../../src/commands/patch/index.js";

test("patch plugin exposes information and long-option abbreviations through the shell", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(patchCommands());
  t.after(() => shell.dispose());
  const help = await shell.exec("patch --hel");
  assert.equal(help.exitCode, 0);
  assert.equal(help.stderr, "");
  assert.ok(help.stdout.startsWith("Usage: patch "));
  const version = await shell.exec("patch -v");
  assert.deepEqual([version.exitCode, version.stdout, version.stderr], [0, "patch (safe-bash virtual implementation)\n", ""]);
  await writeFuseFile(fs, "/target", new TextEncoder().encode("old\n"));
  const applied = await shell.exec("patch --str=0 --qui", {
    stdin: "--- target\n+++ target\n@@ -1 +1 @@\n-old\n+new\n",
  });
  assert.deepEqual([applied.exitCode, applied.stdout, applied.stderr], [0, "", ""]);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/target")), "new\n");
});
