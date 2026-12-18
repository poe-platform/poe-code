import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { applyPatchCommands } from "../../src/commands/apply-patch/index.js";

for (const [input, exitCode, output] of [
  ["\u0085old\u0085\n", 0, "new\n"],
  ["\ufeffold\n", 1, "\ufeffold\n"],
] as const) test(`published apply_patch uses Unicode whitespace: ${JSON.stringify(input)}`, async t => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/file.txt", new TextEncoder().encode(input));
  const shell = new Shell({ fs }).use(applyPatchCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec("apply_patch", {
    stdin: "*** Begin Patch\n*** Update File: /file.txt\n@@\n-old\n+new\n*** End Patch\n",
  });
  assert.equal(result.exitCode, exitCode, result.stderr);
  assert.equal(new TextDecoder("utf-8", { ignoreBOM: true }).decode(await readFuseFile(fs, "/file.txt")), output);
});
