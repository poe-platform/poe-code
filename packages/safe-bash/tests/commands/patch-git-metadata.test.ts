import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, statFusePath } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { patchCommands } from "../../src/commands/patch/index.js";

test("patch plugin creates and renames executable Git files through the shell", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(patchCommands());
  t.after(() => shell.dispose());
  const created = await shell.exec("patch -p1", {
    stdin: "diff --git a/run b/run\nnew file mode 100755\n--- /dev/null\n+++ b/run\n@@ -0,0 +1 @@\n+echo hello\n",
  });
  assert.deepEqual([created.exitCode, created.stdout, created.stderr], [0, "patching file run\n", ""]);
  const renamed = await shell.exec("patch -p1", {
    stdin: "diff --git a/run b/renamed\nsimilarity index 100%\nrename from run\nrename to renamed\n",
  });
  assert.deepEqual([renamed.exitCode, renamed.stdout, renamed.stderr], [0, "patching file run\n", ""]);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/renamed")), "echo hello\n");
  assert.equal((await statFusePath(fs, "/renamed")).mode! & 0o777, 0o755);
  await assert.rejects(statFusePath(fs, "/run"));
});
