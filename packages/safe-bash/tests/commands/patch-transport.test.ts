import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { patchCommands } from "../../src/commands/patch/index.js";

test("published patch unwraps indented RFC 934 input through shell redirection", async t => {
  const fs = createMemoryFuseFileSystem();
  const timestamp = "\t2024-01-01 00:00:00 +0000";
  await writeFuseFile(fs, "/target", new TextEncoder().encode("old\n"));
  await writeFuseFile(fs, "/changes", new TextEncoder().encode(
    `    *** target${timestamp}\n    - - --- target${timestamp}\n    ***************\n    *** 1 ****\n    ! old\n    - - --- 1 ----\n    ! new\n`,
  ));
  const shell = new Shell({ fs }).use(patchCommands());
  t.after(() => shell.dispose());
  const applied = await shell.exec("patch --quiet < changes");
  assert.deepEqual([applied.exitCode, applied.stdout, applied.stderr], [0, "", ""]);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/target")), "new\n");
  const reversed = await shell.exec("patch --quiet --reverse < changes");
  assert.deepEqual([reversed.exitCode, reversed.stdout, reversed.stderr], [0, "", ""]);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/target")), "old\n");
});
