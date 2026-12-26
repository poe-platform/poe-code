import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell, xanCommands } from "../src/index.js";

test("bundled Xan preserves quoted window fallbacks through the public Shell", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(xanCommands());
  const input = new TextEncoder().encode("group,a\nx,1\ny,4\nx,2\n");
  try {
    await writeFuseFile(fs, "/input.csv", input);
    const result = await shell.exec(`xan window 'lag(a, 1, "aucun,β") as previous, lead(a, 1, "a\\"b") as next' -g group input.csv`);
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0,
      'group,a,previous,next\nx,1,"aucun,β",2\ny,4,"aucun,β","a""b"\nx,2,1,"a""b"\n', ""]);
    assert.deepEqual(await readFuseFile(fs, "/input.csv"), input);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
