import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { applyPatchCommands } from "../../src/commands/apply-patch/index.js";
import { Shell } from "../../src/shell/shell.js";

test("bundled apply_patch appends insertion-only hunks while applying later contextual edits", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs });
  t.after(() => shell.dispose());
  shell.use(applyPatchCommands());
  await writeFuseFile(fs, "/file.txt", new TextEncoder().encode("first\nsecond\n"));
  const result = await shell.exec("apply_patch", {
    stdin: "*** Begin Patch\n*** Update File: /file.txt\n@@ first\n+inserted\n@@\n-second\n+changed\n*** End Patch\n",
  });
  assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "Success. Updated the following files:\nM /file.txt\n", ""]);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/file.txt")), "first\nchanged\ninserted\n");
});
