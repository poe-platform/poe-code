import { removeFusePath, rmdirFusePath } from "@poe-code/safe-fs/runtime-core";
import { mkdirFusePath, readFuseDirectory, readFuseFile, statFusePath, type FuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { FsError, createMemoryFuseFileSystem, createMountFuseFileSystem, createOverlayFuseFileSystem } from "../../../src/index.js";

import { encode, snapshot, wrapped } from "./helpers.js";

function snapshotUpper(storage: ReturnType<typeof createMemoryFuseFileSystem>, overrides: Partial<FuseFileSystem> = {}): FuseFileSystem {
  return wrapped(storage, { capabilities: { ...storage.capabilities, snapshotRmdir: true }, ...overrides });
}

for (const merged of [false, true]) {
  test(`snapshot upper refusal preserves late child visibility and prior whiteouts, merged=${merged}`, async () => {
    const upper = createMemoryFuseFileSystem();
    const lower = createMemoryFuseFileSystem();
    await mkdirFusePath(upper, "/empty");
    await writeFuseFile(lower, "/hidden", encode("old whiteout"));
    if (merged) await mkdirFusePath(lower, "/empty");
    const lowerBefore = await snapshot(lower);
    let removals = 0;
    let injected = false;
    const overlay = createOverlayFuseFileSystem({ lower, upper: snapshotUpper(upper, {
      async readdir(path, options) {
        const entries = await readFuseDirectory(upper, path, options);
        if (path === "/empty" && !injected) {
          injected = true;
          await mkdirFusePath(upper, "/empty/nested");
          await writeFuseFile(upper, "/empty/nested/late", encode("surviving child"));
        }
        return entries;
      },
      async rmdir() { removals++; },
    }) });
    await removeFusePath(overlay, "/hidden");
    await assert.rejects(rmdirFusePath(overlay, "/empty"), { code: "ENOTSUP", syscall: "rmdir", path: "/empty" });
    assert.equal(removals, 0, "refuse before marker removal, not after it");
    assert.equal(injected, true);
    assert.deepEqual(await readFuseFile(overlay, "/empty/nested/late"), encode("surviving child"));
    assert.deepEqual(await readFuseFile(upper, "/empty/nested/late"), encode("surviving child"));
    await assert.rejects(statFusePath(overlay, "/hidden"), { code: "ENOENT" });
    assert.deepEqual(await snapshot(lower), lowerBefore);
    assert.notEqual(overlay.capabilities.snapshotRmdir, true);
  });
}

test("snapshot upper refuses lower-only whiteout publication without mutation or copy-up", async () => {
  const upper = createMemoryFuseFileSystem();
  const lower = createMemoryFuseFileSystem();
  await mkdirFusePath(lower, "/parent/empty", { recursive: true });
  const beforeUpper = await snapshot(upper);
  const beforeLower = await snapshot(lower);
  const overlay = createOverlayFuseFileSystem({ lower, upper: snapshotUpper(upper, {
    async rmdir() { assert.fail("unexpected marker removal"); },
    async mkdir() { assert.fail("unexpected copy-up"); },
    async rm() { assert.fail("unexpected recursive removal"); },
  }) });
  await assert.rejects(rmdirFusePath(overlay, "/parent/empty"), { code: "ENOTSUP" });
  assert.equal((await statFusePath(overlay, "/parent/empty")).type, "directory");
  assert.deepEqual(await snapshot(upper), beforeUpper);
  assert.deepEqual(await snapshot(lower), beforeLower);
});

for (const [path, code] of [["/tree", "ENOTEMPTY"], ["/file", "ENOTDIR"], ["/missing", "ENOENT"], ["/", "EBUSY"]] as const) {
  test(`snapshot upper keeps ${code} diagnostics and namespace for ${path}`, async () => {
    const upper = createMemoryFuseFileSystem();
    await mkdirFusePath(upper, "/tree/nested", { recursive: true });
    await writeFuseFile(upper, "/file", encode("unchanged"));
    const before = await snapshot(upper);
    const overlay = createOverlayFuseFileSystem({ lower: createMemoryFuseFileSystem(), upper: snapshotUpper(upper, {
      async rmdir() { assert.fail("unexpected marker removal"); },
    }) });
    await assert.rejects(overlay.rmdir(path), { code, syscall: "rmdir", path });
    assert.deepEqual(await snapshot(upper), before);
  });
}

test("overlay rechecks a snapshot profile enabled during the final emptiness observation", async () => {
  const upper = createMemoryFuseFileSystem();
  await mkdirFusePath(upper, "/empty");
  let enabled = false;
  const backend = wrapped(upper, {
    get capabilities() { return { ...upper.capabilities, snapshotRmdir: enabled }; },
    async readdir(path, options) {
      const result = await readFuseDirectory(upper, path, options);
      if (path === "/empty") enabled = true;
      return result;
    },
    async rmdir() { assert.fail("profile must be rechecked before delegation"); },
  });
  const overlay = createOverlayFuseFileSystem({ lower: createMemoryFuseFileSystem(), upper: createMountFuseFileSystem([{path:'/',core:backend,readOnly:false}]) });
  await assert.rejects(rmdirFusePath(overlay, "/empty"), { code: "ENOTSUP" });
  assert.equal((await statFusePath(overlay, "/empty")).type, "directory");
});

test("snapshot upper preserves pre-aborted cancellation and provider inspection errors", async () => {
  const upper = createMemoryFuseFileSystem();
  await mkdirFusePath(upper, "/empty");
  const overlay = createOverlayFuseFileSystem({ lower: createMemoryFuseFileSystem(), upper: snapshotUpper(upper, {
    async readdir() { throw new FsError("EACCES"); },
    async rmdir() { assert.fail("unexpected marker removal"); },
  }) });
  const controller = new AbortController();
  const reason = new FsError("ENOENT");
  controller.abort(reason);
  await assert.rejects(rmdirFusePath(overlay, "/empty", { signal: controller.signal }), error => error === reason);
  await assert.rejects(rmdirFusePath(overlay, "/empty"), { code: "EACCES", syscall: "rmdir", path: "/empty" });
  assert.equal((await statFusePath(upper, "/empty")).type, "directory");
});

for (const merged of [false, true]) {
  test(`strict upper retains removal over a static snapshot-capable lower, merged=${merged}`, async () => {
    const upper = createMemoryFuseFileSystem();
    const lower = createMemoryFuseFileSystem();
    await mkdirFusePath(lower, "/empty");
    if (merged) await mkdirFusePath(upper, "/empty");
    const before = await snapshot(lower);
    const overlay = createOverlayFuseFileSystem({ upper, lower: snapshotUpper(lower, {
      async rmdir() { assert.fail("lower is never removed"); },
    }) });
    assert.notEqual(overlay.capabilities.snapshotRmdir, true);
    await rmdirFusePath(overlay, "/empty");
    await assert.rejects(statFusePath(overlay, "/empty"), { code: "ENOENT" });
    assert.deepEqual(await snapshot(lower), before);
  });
}
