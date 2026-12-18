import assert from "node:assert/strict";
import test from "node:test";
import { evalSyncCp } from "safe-bash-io-engine/internal";
import { readFuseFile, setattrFusePath, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { cpCommands } from "../../src/commands/cp/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";

test("pinned synchronous cp defers preservation without writing", () => {
  const result = evalSyncCp(["-p", "source", "target"],
    path => path === "source" ? "file" : "missing",
    () => new Uint8Array([1]),
    () => { assert.fail("preserving copies must use the metadata-capable executor"); },
    () => 0o6754);
  assert.equal(result, undefined);
});

test("bundled cp -p preserves special mode bits and reported metadata through Shell", async context => {
  const fs = createMemoryFuseFileSystem();
  const bytes = new Uint8Array([0, 255, 10]);
  await writeFuseFile(fs, "/source", bytes);
  await setattrFusePath(fs, "/source", { mode: 0o6754, atimeNs: 3000000000n, mtimeNs: 4000000000n });
  const source = await statFusePath(fs, "/source");
  const shell = new Shell({ fs }).use(cpCommands());
  context.after(() => shell.dispose());
  const result = await shell.exec("cp -p /source /target");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "");
  const copied = await statFusePath(fs, "/target");
  assert.equal(copied.mode! & 0o7777, 0o6754);
  assert.equal(copied.atimeNs, source.atimeNs);
  assert.equal(copied.mtimeNs, source.mtimeNs);
  assert.equal(copied.uid, source.uid);
  assert.equal(copied.gid, source.gid);
  assert.deepEqual(await readFuseFile(fs, "/target"), bytes);
});
