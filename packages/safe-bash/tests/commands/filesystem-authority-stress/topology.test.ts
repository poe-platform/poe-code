import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFileSystem } from "../../../src/fs/memory/index.js";
import { createMountFileSystem } from "../../../src/fs/mount/index.js";
import { createReadOnlyFileSystem } from "../../../src/fs/readonly/index.js";
import { bytes, command, payload, previous } from "./helpers.js";

for (const name of ["cp", "mv"] as const) for (const shared of [false, true]) for (const existing of [false, true]) {
  test(`${name}: native cross-mount transfer, shared=${shared}, overwrite=${existing}`, async () => {
    const left = createMemoryFileSystem(), right = shared ? left : createMemoryFileSystem();
    await left.writeFile("/source", payload);
    if (existing) await right.writeFile("/target", previous);
    const fs = createMountFileSystem({ root: createMemoryFileSystem(), mounts: { "/left": left, "/right": right } });
    const result = await command(name, ["/left/source", "/right/target"], fs);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.deepEqual(await bytes(right, "/target"), payload);
    assert.deepEqual(await bytes(left, "/source"), name === "mv" ? null : payload);
  });
}

for (const name of ["cp", "mv"] as const) for (const symlink of [false, true]) test(`${name}: repeated mount aliases preserve original bytes, symlink=${symlink}`, async () => {
  const base = createMemoryFileSystem();
  await base.writeFile("/data", payload);
  if (symlink) await base.symlink("data", "/source");
  else await base.link("/data", "/source");
  const fs = createMountFileSystem({ root: createMemoryFileSystem(), mounts: { "/left": base, "/right": base } });
  const result = await command(name, ["/left/source", "/right/source"], fs);
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /same file/u);
  assert.deepEqual(await bytes(base, "/data"), payload);
  if (symlink) assert.equal(await base.readlink("/source"), "data");
});

for (const name of ["cp", "mv"] as const) for (const sourceReadonly of [false, true]) test(`${name}: native readonly ${sourceReadonly ? "source" : "destination"} preserves mount policy`, async () => {
  const left = createMemoryFileSystem(), right = createMemoryFileSystem();
  await left.writeFile("/source", payload);
  await right.writeFile("/target", previous);
  const fs = createMountFileSystem({ root: createMemoryFileSystem(), mounts: {
    "/left": sourceReadonly ? createReadOnlyFileSystem(left) : left,
    "/right": sourceReadonly ? right : createReadOnlyFileSystem(right),
  } });
  const result = await command(name, ["/left/source", "/right/target"], fs);
  const allowed = name === "cp" && sourceReadonly;
  assert.equal(result.exitCode, allowed ? 0 : 1, result.stderr);
  if (!allowed) assert.match(result.stderr, /EROFS/u);
  assert.deepEqual(await bytes(left, "/source"), payload);
  assert.deepEqual(await bytes(right, "/target"), allowed ? payload : previous);
});

test("native independent Memory stores remain distinct despite equal legacy display inode numbers", async () => {
  const left = createMemoryFileSystem(), right = createMemoryFileSystem();
  await left.writeFile("/same", payload);
  await right.writeFile("/same", previous);
  const leftStat = await left.stat("/same"), rightStat = await right.stat("/same");
  assert.equal(leftStat.dev, rightStat.dev);
  assert.equal(leftStat.ino, rightStat.ino);
  const fs = createMountFileSystem({ root: createMemoryFileSystem(), mounts: { "/left": left, "/right": right } });
  const result = await command("cp", ["/left/same", "/right/same"], fs);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(await bytes(left, "/same"), payload);
  assert.deepEqual(await bytes(right, "/same"), payload);
});
