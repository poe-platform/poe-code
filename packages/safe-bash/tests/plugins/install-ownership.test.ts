import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, statFusePath } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/shell.js";
import { installCommands } from "../../src/commands/install/index.js";

test("bundled install accepts matching directory ownership without a host hook", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/target", { mode: 0o700 });
  const shell = new Shell({ fs }).use(installCommands());
  try {
    const result = await shell.exec("install -d -o0 -g0 -m755 /target");
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "", ""]);
    const stat = await statFusePath(fs, "/target");
    assert.deepEqual([stat.uid, stat.gid, stat.mode! & 0o7777], [0, 0, 0o755]);
  } finally { await shell.dispose(); }
});
