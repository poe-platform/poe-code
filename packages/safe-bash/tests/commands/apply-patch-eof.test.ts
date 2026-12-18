import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { applyPatchCommands } from "../../src/commands/apply-patch/index.js";

test("published apply_patch retries trailing empty context through the shell", async t => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/file.txt", new TextEncoder().encode("old\n"));
  const shell = new Shell({ fs }).use(applyPatchCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec("apply_patch", {
    stdin: "*** Begin Patch\n*** Update File: /file.txt\n@@\n-old\n+new\n \n*** End Patch\n",
  });
  assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "Success. Updated the following files:\nM /file.txt\n", ""]);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/file.txt")), "new\n");
});

test("published apply_patch accepts separators and another hunk after EOF", async t => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/file.txt", new TextEncoder().encode("old\n"));
  const shell = new Shell({ fs }).use(applyPatchCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec("apply_patch", {
    stdin: "*** Begin Patch\n*** Update File: /file.txt\n@@\n-old\n+new\n*** End of File\n\n \t\n@@\n+tail\n*** End Patch\n",
  });
  assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "Success. Updated the following files:\nM /file.txt\n", ""]);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/file.txt")), "new\ntail\n");
});
