import { linkFusePath, readlinkFusePath, statFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "../../../src/fs/memory/index.js";
import { createMountFuseFileSystem } from "../../../src/fs/mount/index.js";
import { createReadOnlyFuseFileSystem } from "../../../src/fs/readonly/index.js";
import { bytes, command, payload, previous } from "./helpers.js";

for (const name of ["cp", "mv"] as const) for (const shared of [false, true]) for (const existing of [false, true]) {
  test(`${name}: native cross-mount transfer, shared=${shared}, overwrite=${existing}`, async () => {
    const left = createMemoryFuseFileSystem(), right = shared ? left : createMemoryFuseFileSystem();
    await writeFuseFile(left, "/source", payload);
    if (existing) await writeFuseFile(right, "/target", previous);
    const fs = createMountFuseFileSystem([{path:'/',core:createMemoryFuseFileSystem(),readOnly:false},{path:"/left",core:left,readOnly:false},{path:"/right",core:right,readOnly:false}]);
    const result = await command(name, ["/left/source", "/right/target"], fs);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.deepEqual(await bytes(right, "/target"), payload);
    assert.deepEqual(await bytes(left, "/source"), name === "mv" ? null : payload);
  });
}

for (const name of ["cp", "mv"] as const) for (const symlink of [false, true]) test(`${name}: repeated mount aliases preserve original bytes, symlink=${symlink}`, async () => {
  const base = createMemoryFuseFileSystem();
  await writeFuseFile(base, "/data", payload);
  if (symlink) await symlinkFusePath(base, "data", "/source");
  else await linkFusePath(base, "/data", "/source");
  const fs = createMountFuseFileSystem([{path:'/',core:createMemoryFuseFileSystem(),readOnly:false},{path:"/left",core:base,readOnly:false},{path:"/right",core:base,readOnly:false}]);
  const result = await command(name, ["/left/source", "/right/source"], fs);
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /same file/u);
  assert.deepEqual(await bytes(base, "/data"), payload);
  if (symlink) assert.equal(await readlinkFusePath(base, "/source"), "data");
});

for (const name of ["cp", "mv"] as const) for (const sourceReadonly of [false, true]) test(`${name}: native readonly ${sourceReadonly ? "source" : "destination"} preserves mount policy`, async () => {
  const left = createMemoryFuseFileSystem(), right = createMemoryFuseFileSystem();
  await writeFuseFile(left, "/source", payload);
  await writeFuseFile(right, "/target", previous);
  const fs = createMountFuseFileSystem([{path:'/',core:createMemoryFuseFileSystem(),readOnly:false},{path:"/left",core:sourceReadonly ? createReadOnlyFuseFileSystem(left) : left,readOnly:false},{path:"/right",core:sourceReadonly ? right : createReadOnlyFuseFileSystem(right),readOnly:false}]);
  const result = await command(name, ["/left/source", "/right/target"], fs);
  const allowed = name === "cp" && sourceReadonly;
  assert.equal(result.exitCode, allowed ? 0 : 1, result.stderr);
  if (name === "mv") {
    // Readonly views withdraw the receipts needed to admit a cross-mount move.
    assert.equal(result.stderr, sourceReadonly
      ? "mv: ENOTSUP: conditional source removal unavailable '/left/source'\n"
      : "mv: ENOTSUP: cross-device move requires conditional publication '/right/target'\n");
  } else if (!allowed) assert.match(result.stderr, /EROFS/u);
  assert.deepEqual(await bytes(left, "/source"), payload);
  assert.deepEqual(await bytes(right, "/target"), allowed ? payload : previous);
});

test("native independent Memory stores remain distinct despite equal legacy display inode numbers", async () => {
  const left = createMemoryFuseFileSystem(), right = createMemoryFuseFileSystem();
  await writeFuseFile(left, "/same", payload);
  await writeFuseFile(right, "/same", previous);
  const leftStat = await statFusePath(left, "/same"), rightStat = await statFusePath(right, "/same");
  assert.equal(leftStat.dev, rightStat.dev);
  assert.equal(leftStat.ino, rightStat.ino);
  const fs = createMountFuseFileSystem([{path:'/',core:createMemoryFuseFileSystem(),readOnly:false},{path:"/left",core:left,readOnly:false},{path:"/right",core:right,readOnly:false}]);
  const result = await command("cp", ["/left/same", "/right/same"], fs);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(await bytes(left, "/same"), payload);
  assert.deepEqual(await bytes(right, "/same"), payload);
});
