import assert from "node:assert/strict";
import test from "node:test";
import { readFuseDirectory } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { applyPatchCommands } from "../../src/commands/apply-patch/index.js";

test("published apply_patch closes excessive patch input before draining it", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(applyPatchCommands({ limits: { maxLines: 4 } }));
  t.after(() => shell.dispose());
  const encoder = new TextEncoder();
  let reads = 0, closed = false;
  const result = await shell.exec("apply_patch", { stdin: { async *[Symbol.asyncIterator]() {
    try {
      reads++; yield encoder.encode("*** Begin Patch\n*** Add File: /file\n");
      for (let i = 0; i < 32; i++) { reads++; yield encoder.encode("+x\n".repeat(8)); }
      reads++; yield encoder.encode("*** End Patch\n");
    } finally { closed = true; }
  } } });
  assert.deepEqual([result.exitCode, result.stdout, result.stderr], [1, "", "apply_patch: maxLines limit exceeded\n"]);
  assert.equal(closed, true);
  assert.equal(reads, 2);
  assert.deepEqual(await readFuseDirectory(fs, "/"), []);
});
