import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell } from "../src/shell/index.js";
import { patchCommands } from "../src/commands/patch/index.js";

for (const failed of [false, true]) {
  test(`bundled Patch leaves no input backup with alternate output: ${failed ? "failure" : "success"}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(patchCommands());
    const patch = "--- target\n+++ target\n@@ -1 +1 @@\n-old\n+new\n";
    const original = failed ? "different\n" : "old\n";
    try {
      await writeFuseFile(fs, "/target", new TextEncoder().encode(original));
      await writeFuseFile(fs, "/input.patch", new TextEncoder().encode(patch));
      const result = await shell.exec("patch -t -o result -b -Vnumbered -r custom.rej < input.patch");
      assert.equal(result.exitCode, failed ? 1 : 0);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, "patching file result (read from target)\n" + (failed
        ? "Hunk #1 FAILED at 1.\n1 out of 1 hunk FAILED -- saving rejects to file custom.rej\n" : ""));
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/target")), original);
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/result")), failed ? original : "new\n");
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(),
        [...(failed ? ["custom.rej"] : []), "input.patch", "result", "target"]);
      if (failed) assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/custom.rej")), patch);
    } finally {
      await shell.dispose();
      await fs.destroy();
    }
  });
}
