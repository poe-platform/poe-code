import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { patchCommands } from "../../src/commands/patch/index.js";

test("published patch applies ed and old context input through the shell", async t => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/target", new TextEncoder().encode("old\n"));
  const shell = new Shell({ fs }).use(patchCommands());
  t.after(() => shell.dispose());
  const ed = await shell.exec("patch --ed target", { stdin: "1c\nedited\n.\n" });
  assert.deepEqual([ed.exitCode, ed.stdout, ed.stderr], [0, "", ""]);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/target")), "edited\n");
  const context = await shell.exec("patch -c target", {
    stdin: "*** target\n--- target\n***************\n*** 1\n! edited\n--- 1\n! final\n",
  });
  assert.deepEqual([context.exitCode, context.stdout, context.stderr], [0, "patching file target\n", ""]);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/target")), "final\n");
});
