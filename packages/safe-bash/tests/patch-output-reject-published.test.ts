import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell } from "../src/shell/index.js";
import { patchCommands } from "../src/commands/patch/index.js";

test("bundled Patch names rejects after its selected output", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(patchCommands());
  const patch = "--- target\n+++ target\n@@ -1 +1 @@\n-old\n+new\n";
  try {
    await writeFuseFile(fs, "/target", new TextEncoder().encode("different\n"));
    await writeFuseFile(fs, "/input.patch", new TextEncoder().encode(patch));
    const result = await shell.exec("patch -t -o result --no-backup-if-mismatch < input.patch");
    assert.equal(result.exitCode, 1);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "patching file result (read from target)\nHunk #1 FAILED at 1.\n1 out of 1 hunk FAILED -- saving rejects to file result.rej\n");
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/result.rej")), patch);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/target")), "different\n");
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/result")), "different\n");
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.patch", "result", "result.rej", "target"]);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
