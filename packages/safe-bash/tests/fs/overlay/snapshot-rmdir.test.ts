import { removeFusePath, rmdirFusePath } from "@poe-code/safe-fs/runtime-core";
import { mkdirFusePath, readFuseFile, statFusePath, type FuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { FsError, createMemoryFuseFileSystem, createMountFuseFileSystem, createOverlayFuseFileSystem } from "../../../src/index.js";

import { encode, snapshot, wrapped } from "./helpers.js";

function snapshotUpper(storage: ReturnType<typeof createMemoryFuseFileSystem>, overrides: Partial<FuseFileSystem> = {}, enabled = () => true): FuseFileSystem {
  const view = wrapped(storage, overrides);
  const lookup = view.lookup.bind(view), getattr = view.getattr.bind(view);
  view.lookup = async (...args) => { const entry = await lookup(...args); return { ...entry, attr: { ...entry.attr, snapshotRmdir: enabled() } }; };
  view.getattr = async (...args) => ({ ...await getattr(...args), snapshotRmdir: enabled() });
  return view;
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
    let removing = false;
    const overlay = createOverlayFuseFileSystem({ lower, upper: snapshotUpper(upper, {
      async access(ino, mode, options) {
        await upper.access(ino, mode, options);
        if (removing && ino === upper.root && mode === 3 && !injected) {
          injected = true;
          await mkdirFusePath(upper, "/empty/nested");
          await writeFuseFile(upper, "/empty/nested/late", encode("surviving child"));
        }
      },
      async rmdir() { removals++; },
    }) });
    await removeFusePath(overlay, "/hidden");
    removing = true;
    await assert.rejects(rmdirFusePath(overlay, "/empty"), { code: "ENOTSUP" });
    await assert.rejects(rmdirFusePath(overlay, "/empty"), { code: "ENOTEMPTY" });
    assert.equal(removals, 0, "refuse before marker removal, not after it");
    assert.equal(injected, true);
    assert.deepEqual(await readFuseFile(overlay, "/empty/nested/late"), encode("surviving child"));
    assert.deepEqual(await readFuseFile(upper, "/empty/nested/late"), encode("surviving child"));
    await assert.rejects(statFusePath(overlay, "/hidden"), { code: "ENOENT" });
    assert.deepEqual(await snapshot(lower), lowerBefore);
    assert.notEqual((await overlay.getattr(overlay.root)).snapshotRmdir, true);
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
    async removeRecursive() { assert.fail("unexpected recursive removal"); },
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
    await assert.rejects(rmdirFusePath(overlay, path), { code });
    assert.deepEqual(await snapshot(upper), before);
  });
}

test("overlay rechecks a snapshot profile enabled during the final emptiness observation", async () => {
  const upper = createMemoryFuseFileSystem();
  await mkdirFusePath(upper, "/empty");
  let enabled = false;
  const empty = await upper.lookup(upper.root, encode("empty"));
  const backend = snapshotUpper(upper, {
    async readdir(ino, dh, offset, size, options) {
      const result = await upper.readdir(ino, dh, offset, size, options);
      if (ino === empty.ino) enabled = true;
      return result;
    },
    async rmdir() { assert.fail("profile must be rechecked before delegation"); },
  }, () => enabled);
  const overlay = createOverlayFuseFileSystem({ lower: createMemoryFuseFileSystem(), upper: createMountFuseFileSystem([{path:'/',core:backend,readOnly:false}]) });
  await assert.rejects(rmdirFusePath(overlay, "/empty"), { code: "ENOTSUP" });
  await upper.forget(empty.ino, 1);
  assert.equal((await statFusePath(overlay, "/empty")).type, "directory");
});

test("snapshot upper preserves pre-aborted cancellation and refuses opaque inspection errors", async () => {
  const upper = createMemoryFuseFileSystem();
  await mkdirFusePath(upper, "/empty");
  let inspections = 0;
  // A plain facade has no registered atomic inspection and must use directory reads.
  const provider = { ...snapshotUpper(upper, {
    async readdir() { inspections++; throw new FsError("EACCES"); },
    async rmdir() { assert.fail("unexpected marker removal"); },
  }) };
  const overlay = createOverlayFuseFileSystem({ lower: createMemoryFuseFileSystem(), upper: provider });
  const controller = new AbortController();
  const reason = new FsError("ENOENT");
  controller.abort(reason);
  await assert.rejects(rmdirFusePath(overlay, "/empty", { signal: controller.signal }), error => error === reason);
  assert.equal(inspections, 0);
  await assert.rejects(rmdirFusePath(overlay, "/empty"), { code: "ENOTSUP" });
  assert.equal(inspections, 1);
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
    assert.notEqual((await overlay.getattr(overlay.root)).snapshotRmdir, true);
    await rmdirFusePath(overlay, "/empty");
    await assert.rejects(statFusePath(overlay, "/empty"), { code: "ENOENT" });
    assert.deepEqual(await snapshot(lower), before);
  });
}
