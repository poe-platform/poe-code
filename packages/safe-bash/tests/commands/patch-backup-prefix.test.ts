import assert from "node:assert/strict";
import test from "node:test";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { patchCommands } from "../../src/commands/patch/index.js";

test("published patch prefix suppresses the default backup suffix", async t => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work");
  await writeFuseFile(fs, "/work/target", new TextEncoder().encode("old\n"));
  const shell = new Shell({ fs, cwd: "/work" }).use(patchCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec("SIMPLE_BACKUP_SUFFIX=.env patch -b -B saved-", {
    stdin: "--- target\n+++ target\n@@ -1 +1 @@\n-old\n+new\n",
  });
  assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "patching file target\n", ""]);
  assert.deepEqual((await readFuseDirectory(fs, "/work")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["saved-target", "target"]);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/target")), "new\n");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/saved-target")), "old\n");
});
