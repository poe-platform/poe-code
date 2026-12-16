import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { patchCommands } from "../../src/commands/patch/index.js";

test("published patch plugin enforces prerequisites and explicit batch reversal", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(patchCommands());
  t.after(() => shell.dispose());
  await writeFuseFile(fs, "/target", new TextEncoder().encode("old\n"));
  const diff = "--- target\n+++ target\n@@ -1 +1 @@\n-old\n+new\n";
  const refused = await shell.exec("patch --batch", { stdin: `Prereq: v1\n${diff}` });
  assert.deepEqual([refused.exitCode, refused.stdout, refused.stderr],
    [2, "", "patch: **** This file doesn't appear to be the v1 version -- aborting.\n"]);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/target")), "old\n");
  const applied = await shell.exec("patch --batch", { stdin: diff });
  assert.deepEqual([applied.exitCode, applied.stdout, applied.stderr], [0, "patching file target\n", ""]);
  const skipped = await shell.exec("patch", { stdin: diff });
  assert.equal(skipped.exitCode, 1);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/target")), "new\n");
  const reversed = await shell.exec("patch --batch", { stdin: diff });
  assert.deepEqual([reversed.exitCode, reversed.stdout, reversed.stderr],
    [0, "patching file target\nReversed (or previously applied) patch detected!  Assuming -R.\n", ""]);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/target")), "old\n");
});
