import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseFile, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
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

test("bundled install skips the same entry when comparison and caller identity match", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/source", Uint8Array.of(42), { mode: 0o755 });
  const before = await statFusePath(fs, "/source");
  const shell = new Shell({ fs }).use(installCommands({ identity: { uid: 0, gid: 0 } }));
  try {
    const result = await shell.exec("install -Cbv /source /./source");
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "", ""]);
    assert.equal((await statFusePath(fs, "/source")).ino, before.ino);
    assert.deepEqual(await readFuseFile(fs, "/source"), Uint8Array.of(42));
    await assert.rejects(statFusePath(fs, "/source~"), { code: "ENOENT" });
  } finally { await shell.dispose(); }
});
