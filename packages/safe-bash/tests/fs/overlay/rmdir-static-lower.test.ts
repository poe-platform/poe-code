import { removeFusePath, rmdirFusePath } from "@poe-code/safe-fs/runtime-core";
import { mkdirFusePath, readFuseDirectory, readFuseFile, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "../../../src/fs/memory/index.js";
import { createOverlayFuseFileSystem } from "../../../src/fs/overlay/index.js";
import { encode, immutable, snapshot, wrapped } from "./helpers.js";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

for (const merged of [false, true]) {
  test(`static lower hidden descendants, merged=${merged}: removal and recreation preserve every lower entry`, async () => {
    const lower = createMemoryFuseFileSystem();
    const upper = createMemoryFuseFileSystem();
    await mkdirFusePath(lower, "/tree/deep", { recursive: true });
    await writeFuseFile(lower, "/tree/deep/child", encode("hidden physical lower bytes"));
    await writeFuseFile(lower, "/sibling", encode("untouched"));
    if (merged) await mkdirFusePath(upper, "/tree");
    const lowerBefore = await snapshot(lower);
    const protectedLower = immutable(lower);
    const overlay = createOverlayFuseFileSystem({ upper, lower: protectedLower.lower });
    await removeFusePath(overlay, "/tree/deep", { recursive: true });
    assert.deepEqual(await readFuseDirectory(overlay, "/tree"), []);
    await rmdirFusePath(overlay, "/tree");
    await assert.rejects(statFusePath(overlay, "/tree"), { code: "ENOENT" });
    await assert.rejects(readFuseFile(overlay, "/tree/deep/child"), { code: "ENOENT" });
    assert.deepEqual(await snapshot(lower), lowerBefore);
    await mkdirFusePath(overlay, "/tree");
    assert.deepEqual(await readFuseDirectory(overlay, "/tree"), []);
    await writeFuseFile(overlay, "/tree/new", encode("new upper bytes"));
    assert.deepEqual(await readFuseDirectory(overlay, "/tree"), [{ name: "new", type: "file" }]);
    assert.deepEqual(await readFuseFile(overlay, "/tree/new"), encode("new upper bytes"));
    await assert.rejects(rmdirFusePath(overlay, "/tree"), { code: "ENOTEMPTY", syscall: "rmdir", path: "/tree" });
    assert.deepEqual(await snapshot(lower), lowerBefore);
    assert.deepEqual(protectedLower.mutations, []);
  });
}

test("lower-only whiteout removal needs no upper deletion primitive or parent copy-up", async () => {
  const lower = createMemoryFuseFileSystem();
  const upper = createMemoryFuseFileSystem();
  await mkdirFusePath(lower, "/parent/empty", { recursive: true });
  await writeFuseFile(lower, "/parent/sibling", encode("preserved"));
  const before = await snapshot(lower);
  const provider = new Proxy(upper, {
    get(target, property) {
      if (property === "rmdir") return undefined;
      if (["rm", "mkdir", "rename", "writeFile"].includes(String(property))) return () => assert.fail(`unexpected ${String(property)}`);
      const value: unknown = Reflect.get(target, property);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  const protectedLower = immutable(lower);
  const overlay = createOverlayFuseFileSystem({ upper: provider, lower: protectedLower.lower });
  await rmdirFusePath(overlay, "/parent/empty/");
  await assert.rejects(statFusePath(overlay, "/parent/empty"), { code: "ENOENT" });
  assert.deepEqual(await readFuseDirectory(overlay, "/parent"), [{ name: "sibling", type: "file" }]);
  assert.deepEqual(await readFuseDirectory(upper, "/"), []);
  assert.deepEqual(await snapshot(lower), before);
  assert.deepEqual(protectedLower.mutations, []);
});

test("a hidden physical upper child is not removed through a recursive fallback", async () => {
  const lower = createMemoryFuseFileSystem();
  const upper = createMemoryFuseFileSystem();
  await mkdirFusePath(upper, "/empty");
  await writeFuseFile(upper, "/empty/hidden", encode("physical upper child"));
  await mkdirFusePath(lower, "/empty");
  const before = await snapshot(lower);
  let calls = 0;
  const overlay = createOverlayFuseFileSystem({ upper: wrapped(upper, {
    async readdir(path, options) { return path === "/empty" ? [] : readFuseDirectory(upper, path, options); },
    async rmdir(path, options) { calls++; return upper.rmdir(path, options); },
    async rm() { assert.fail("recursive fallback"); },
    async rename() { assert.fail("staged deletion"); },
  }), lower });
  await assert.rejects(rmdirFusePath(overlay, "/empty"), { code: "ENOTEMPTY", syscall: "rmdir", path: "/empty" });
  assert.equal(calls, 1);
  assert.deepEqual(await readFuseFile(upper, "/empty/hidden"), encode("physical upper child"));
  assert.equal((await statFusePath(overlay, "/empty")).type, "directory");
  assert.deepEqual(await snapshot(lower), before);
});

for (const merged of [false, true]) {
  test(`same-instance child queued before removal, merged=${merged}, survives with ENOTEMPTY`, async () => {
    const lower = createMemoryFuseFileSystem();
    const upper = createMemoryFuseFileSystem();
    await mkdirFusePath(lower, "/empty");
    if (merged) await mkdirFusePath(upper, "/empty");
    const before = await snapshot(lower);
    const overlay = createOverlayFuseFileSystem({ upper, lower });
    const writing = writeFuseFile(overlay, "/empty/child", encode("queued child"));
    const removing = rmdirFusePath(overlay, "/empty");
    await Promise.all([writing, assert.rejects(removing, { code: "ENOTEMPTY", syscall: "rmdir", path: "/empty" })]);
    assert.deepEqual(await readFuseFile(overlay, "/empty/child"), encode("queued child"));
    assert.deepEqual(await snapshot(lower), before);
  });
}

for (const recreate of [false, true]) {
  test(`same-instance child queued after lower removal, recreate=${recreate}, follows namespace order`, { timeout: 2_000 }, async () => {
    const lower = createMemoryFuseFileSystem();
    const upper = createMemoryFuseFileSystem();
    await mkdirFusePath(lower, "/empty");
    const before = await snapshot(lower);
    const entered = deferred();
    const release = deferred();
    let firstListing = true;
    const overlay = createOverlayFuseFileSystem({ upper, lower: wrapped(lower, {
      async readdir(path, options) {
        if (path === "/empty" && firstListing) {
          firstListing = false;
          entered.resolve();
          await release.promise;
        }
        return readFuseDirectory(lower, path, options);
      },
    }) });
    const removing = rmdirFusePath(overlay, "/empty");
    await entered.promise;
    const creating = recreate ? mkdirFusePath(overlay, "/empty") : Promise.resolve();
    const writing = writeFuseFile(overlay, "/empty/child", encode("queued child"));
    const expectedWriting = recreate ? writing : assert.rejects(writing, { code: "ENOENT" });
    release.resolve();
    await Promise.all([removing, creating, expectedWriting]);
    if (recreate) {
      assert.deepEqual(await readFuseDirectory(overlay, "/empty"), [{ name: "child", type: "file" }]);
      assert.deepEqual(await readFuseFile(overlay, "/empty/child"), encode("queued child"));
    } else {
      await assert.rejects(statFusePath(overlay, "/empty"), { code: "ENOENT" });
      await assert.rejects(statFusePath(upper, "/empty"), { code: "ENOENT" });
    }
    assert.deepEqual(await snapshot(lower), before);
  });
}
