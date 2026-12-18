import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { applyPatchCommands } from "../../src/commands/apply-patch/index.js";

test("published apply_patch preserves NUL text through shell stdin", async t => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/f", new Uint8Array([97, 0, 98, 10, 111, 108, 100, 10]));
  const shell = new Shell({ fs }).use(applyPatchCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec("apply_patch", {
    stdin: "*** Begin Patch\n*** Update File: /f\n@@\n-old\n+new\n*** Add File: /added\n+x\0y\n*** End Patch\n",
  });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(await readFuseFile(fs, "/f"), new Uint8Array([97, 0, 98, 10, 110, 101, 119, 10]));
  assert.deepEqual(await readFuseFile(fs, "/added"), new Uint8Array([120, 0, 121, 10]));
});
