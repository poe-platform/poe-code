import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { Shell } from "../../src/shell/shell.js";
import { duCommands } from "../../src/commands/du/index.js";

test("bundled du version output obeys configured limits", async () => {
  const banner = "du (safe-bash virtual implementation)\n";
  for (const limits of [{ maxOutputBytes: 1 }, { maxArgumentBytes: 1 }, { maxSteps: 1 }, { maxOutputBytes: Buffer.byteLength(banner) }]) {
    const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(duCommands({ limits }));
    try {
      const result = await shell.exec("du --version");
      const sufficient = limits.maxOutputBytes === Buffer.byteLength(banner);
      assert.equal(result.exitCode, sufficient ? 0 : 1);
      assert.equal(result.stdout, sufficient ? banner : "");
      if (limits.maxOutputBytes !== undefined) assert.ok(Buffer.byteLength(result.stdout + result.stderr) <= limits.maxOutputBytes);
    } finally { await shell.dispose(); }
  }
});
