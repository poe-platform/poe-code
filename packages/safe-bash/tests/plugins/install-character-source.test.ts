import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createDeviceFuseFileSystem, statFusePath } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/shell.js";
import { installCommands } from "../../src/commands/install/index.js";

test("bundled install creates a regular file from virtual /dev/null", async () => {
  const fs = createDeviceFuseFileSystem(createMemoryFuseFileSystem(), undefined, "null");
  const shell = new Shell({ fs }).use(installCommands());
  try {
    const result = await shell.exec("install -m640 /dev/null /target");
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "", ""]);
    const target = await statFusePath(fs, "/target");
    assert.deepEqual([target.type, target.size, target.mode! & 0o7777], ["file", 0n, 0o640]);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
