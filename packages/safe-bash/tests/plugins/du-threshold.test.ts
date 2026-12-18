import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/shell.js";
import { duCommands } from "../../src/commands/du/index.js";

test("bundled du applies base-zero thresholds and rejects invalid octal", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(duCommands());
  try {
    await writeFuseFile(fs, "/eight", new Uint8Array(8));
    await writeFuseFile(fs, "/sixteen", new Uint8Array(16));
    for (const [command, stdout] of [
      ["du -b -t010 /eight", "8\t/eight\n"],
      ["du -b --threshold=0x10 /sixteen", "16\t/sixteen\n"],
      ["du -b -t-010 /eight /sixteen", "8\t/eight\n"],
    ] as const) {
      const result = await shell.exec(command);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, stdout, ""]);
    }
    const invalid = await shell.exec("du -b -t09 /eight");
    assert.equal(invalid.exitCode, 1);
    assert.equal(invalid.stdout, "");
    assert.match(invalid.stderr, /invalid --threshold argument/u);
  } finally { await shell.dispose(); }
});
