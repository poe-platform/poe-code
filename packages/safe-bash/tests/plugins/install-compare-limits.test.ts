import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/shell.js";
import { installCommands } from "../../src/commands/install/index.js";

test("bundled install rejects oversized comparisons before reading either file", async t => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/source", Uint8Array.of(42), { mode: 0o755 });
  await writeFuseFile(fs, "/target", Uint8Array.of(42), { mode: 0o755 });
  const before = await statFusePath(fs, "/target");
  const open = t.mock.fn(fs.open), read = t.mock.fn(fs.read);
  const host = { ...fs, open, read };
  delete host.readChild;
  delete host.openReadRange;
  delete host.openSnapshot;
  const shell = new Shell({ fs: host }).use(installCommands({ identity: { uid: 0, gid: 0 }, limits: { maxFileBytes: 0 } }));
  try {
    const result = await shell.exec("install -Cb /source /target");
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /File too large/);
    assert.equal(open.mock.callCount(), 0);
    assert.equal(read.mock.callCount(), 0);
    assert.deepEqual(await statFusePath(fs, "/target"), before);
    assert.deepEqual(await readFuseFile(fs, "/target"), Uint8Array.of(42));
    await assert.rejects(statFusePath(fs, "/target~"), { code: "ENOENT" });
  } finally { await shell.dispose(); }
});
