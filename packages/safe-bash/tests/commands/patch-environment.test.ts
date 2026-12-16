import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { patchCommands } from "../../src/commands/patch/index.js";

test("published patch receives exported defaults and command-local overrides", async t => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/target", new TextEncoder().encode("old\n"));
  const shell = new Shell({ fs }).use(patchCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec('export VERSION_CONTROL=numbered QUOTING_STYLE=c; PATCH_VERSION_CONTROL=simple SIMPLE_BACKUP_SUFFIX=.bak patch -b', {
    stdin: "--- target\n+++ target\n@@ -1 +1 @@\n-old\n+new\n",
  });
  assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, 'patching file "target"\n', ""]);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/target")), "new\n");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/target.bak")), "old\n");
});
