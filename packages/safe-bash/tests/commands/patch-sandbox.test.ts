import assert from "node:assert/strict";
import test from "node:test";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { patchCommands } from "../../src/commands/patch/index.js";

test("published patch exposes its sandbox limits and accepts disabled acquisition", async t => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/target", new TextEncoder().encode("old\n"));
  const shell = new Shell({ fs }).use(patchCommands());
  t.after(() => shell.dispose());
  const help = await shell.exec("patch --help");
  assert.equal(help.exitCode, 0);
  assert.equal(help.stderr, "");
  assert.ok(help.stdout.includes("--get=0, -g0"));
  assert.ok(help.stdout.includes("--follow-symlinks, symlink paths, and hard-linked targets are unsupported"));
  const stdin = "--- target\n+++ target\n@@ -1 +1 @@\n-old\n+new\n";
  const before = await readFuseDirectory(fs, "/");
  const rejected = await shell.exec("patch -g1", { stdin });
  assert.deepEqual([rejected.exitCode, rejected.stdout, rejected.stderr], [2, "", "patch: version-control acquisition is unsupported; use -g0\n"]);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/target")), "old\n");
  assert.deepEqual(await readFuseDirectory(fs, "/"), before);
  const applied = await shell.exec("PATCH_GET=1 patch -g0", { stdin });
  assert.deepEqual([applied.exitCode, applied.stdout, applied.stderr], [0, "patching file target\n", ""]);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/target")), "new\n");
});
