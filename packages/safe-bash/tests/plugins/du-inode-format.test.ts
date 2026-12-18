import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/shell.js";
import { duCommands } from "../../src/commands/du/index.js";

test("bundled du formats inode reports and totals in human-readable units", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(duCommands());
  try {
    await mkdirFusePath(fs, "/tree");
    for (let index = 0; index < 1023; index++) await writeFuseFile(fs, `/tree/${index}`, new Uint8Array());
    const result = await shell.exec("du --inodes -h -sc /tree");
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "1.0K\t/tree\n1.0K\ttotal\n", ""]);
  } finally { await shell.dispose(); }
});
