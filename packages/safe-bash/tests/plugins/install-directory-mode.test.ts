import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, statFusePath } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/shell.js";
import { installCommands } from "../../src/commands/install/index.js";

test("bundled install preserves directory set-ID bits unless explicitly cleared", async t => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/dir", { mode: 0o2775 });
  const shell = new Shell({ fs }).use(installCommands());
  t.after(() => shell.dispose());
  const preserve = await shell.exec("install -d -m755 /dir");
  assert.deepEqual([preserve.exitCode, preserve.stdout, preserve.stderr], [0, "", ""]);
  assert.equal((await statFusePath(fs, "/dir")).mode! & 0o7777, 0o2755);
  const clear = await shell.exec("install -d -m00755 /dir");
  assert.deepEqual([clear.exitCode, clear.stdout, clear.stderr], [0, "", ""]);
  assert.equal((await statFusePath(fs, "/dir")).mode! & 0o7777, 0o755);
});
