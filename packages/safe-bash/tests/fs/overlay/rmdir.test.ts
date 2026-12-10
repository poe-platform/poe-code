import { readlinkFusePath, rmdirFusePath, symlinkFusePath } from "@poe-code/safe-fs/runtime-core";
import { mkdirFusePath, readFuseDirectory, readFuseFile, removeFusePath, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { FsError } from "../../../src/contracts/index.js";
import { createMemoryFuseFileSystem } from "../../../src/fs/memory/index.js";
import { createOverlayFuseFileSystem } from "../../../src/fs/overlay/index.js";
import { decode, encode, immutable, snapshot, wrapped } from "./helpers.js";

function errorCode(code: string) {
  return (error: unknown) => {
    assert.ok(error instanceof FsError);
    assert.equal(error.code, code);
    return true;
  };
}

test("overlay rmdir uses only backing rmdir and preserves whiteouted lower descendants", async () => {
  const upper = createMemoryFuseFileSystem();
  const lower = createMemoryFuseFileSystem();
  await mkdirFusePath(lower, "/tree");
  await writeFuseFile(lower, "/tree/old", encode("lower bytes"));
  const controller = new AbortController();
  const options = { signal: controller.signal };
  let armed = false;
  let calls = 0;
  const protectedLower = immutable(lower);
  const overlay = createOverlayFuseFileSystem({ upper: wrapped(upper, {
    async removeRecursive(...args) { assert.equal(armed, false, "no recursive removal while rmdir runs"); return upper.removeRecursive!(...args); },
    async rmdir(parent, name, received) {
      calls++;
      assert.equal(parent, upper.root);
      assert.equal(decode(name), "tree");
      assert.ok(received?.signal);
      return upper.rmdir!(parent, name, received);
    },
  }), lower: protectedLower.lower });
  await removeFusePath(overlay, "/tree", { recursive: true });
  await mkdirFusePath(overlay, "/tree");
  armed = true;
  await rmdirFusePath(overlay, "/tree/", options);
  assert.equal(calls, 1);
  await assert.rejects(statFusePath(overlay, "/tree"), { code: "ENOENT" });
  assert.deepEqual(await readFuseFile(lower, "/tree/old"), encode("lower bytes"));
  assert.deepEqual(protectedLower.mutations, []);
  armed = false;
  await mkdirFusePath(overlay, "/tree");
  assert.deepEqual(await readFuseDirectory(overlay, "/tree"), []);
  assert.deepEqual(await readFuseFile(lower, "/tree/old"), encode("lower bytes"));
});

for (const [path, code] of [["/missing", "ENOENT"], ["/file", "ENOTDIR"], ["/link", "ENOTDIR"],
  ["/link/", "ENOTDIR"], ["/tree", "ENOTEMPTY"], ["/", "EBUSY"], ["/empty/.", "EINVAL"]] as const) {
  test(`overlay rmdir ${path} reports ${code} without hiding descendants`, async () => {
    const upper = createMemoryFuseFileSystem();
    const lower = createMemoryFuseFileSystem();
    await mkdirFusePath(lower, "/tree/deep", { recursive: true });
    await writeFuseFile(lower, "/tree/deep/file", encode("preserved"));
    const overlay = createOverlayFuseFileSystem({ upper, lower });
    await mkdirFusePath(overlay, "/empty");
    await writeFuseFile(overlay, "/file", encode("preserved"));
    await symlinkFusePath(overlay, "/empty", "/link");
    await assert.rejects(rmdirFusePath(overlay, path), errorCode(code));
    assert.deepEqual(await readFuseFile(overlay, "/tree/deep/file"), encode("preserved"));
    assert.deepEqual(await readFuseFile(lower, "/tree/deep/file"), encode("preserved"));
    assert.equal(await readlinkFusePath(overlay, "/link"), "/empty");
  });
}

test("overlay rmdir retains a raced upper child and does not publish a whiteout", async () => {
  const upper = createMemoryFuseFileSystem();
  const overlay = createOverlayFuseFileSystem({ upper: wrapped(upper, {
    async rmdir(parent, name, options) {
      await writeFuseFile(upper, "/empty/child", encode("raced child"));
      return upper.rmdir!(parent, name, options);
    },
  }), lower: createMemoryFuseFileSystem() });
  await mkdirFusePath(overlay, "/empty");
  await assert.rejects(rmdirFusePath(overlay, "/empty"), errorCode("EAGAIN"));
  await assert.rejects(rmdirFusePath(overlay, "/empty"), errorCode("ENOTEMPTY"));
  assert.deepEqual(await readFuseFile(overlay, "/empty/child"), encode("raced child"));
  assert.deepEqual(await readFuseFile(upper, "/empty/child"), encode("raced child"));
});

for (const merged of [false, true]) {
  test(`overlay static lower directory, merged=${merged}: removes only the visible empty directory`, async () => {
    const upper = createMemoryFuseFileSystem();
    const lower = createMemoryFuseFileSystem();
    await mkdirFusePath(lower, "/empty");
    await mkdirFusePath(lower, "/sibling/deep", { recursive: true });
    await writeFuseFile(lower, "/sibling/deep/child", encode("unchanged lower sibling"));
    if (merged) await mkdirFusePath(upper, "/empty");
    const before = await snapshot(lower);
    let removals = 0;
    const protectedLower = immutable(lower);
    const overlay = createOverlayFuseFileSystem({ upper: wrapped(upper, {
      async rmdir(parent, name, options) { removals++; return upper.rmdir!(parent, name, options); },
      async removeRecursive() { assert.fail("recursive deletion"); },
      async rename() { assert.fail("staged rename"); },
      async mkdir() { assert.fail("staged mkdir"); },
    }), lower: protectedLower.lower });
    await rmdirFusePath(overlay, "/empty");
    assert.equal(removals, merged ? 1 : 0);
    await assert.rejects(statFusePath(overlay, "/empty"), { code: "ENOENT" });
    await assert.rejects(statFusePath(upper, "/empty"), { code: "ENOENT" });
    assert.deepEqual((await readFuseDirectory(overlay, "/")).map(e => ({ name: decode(e.name), type: e.type })), [{ name: "sibling", type: "directory" }]);
    assert.deepEqual(await snapshot(lower), before);
    assert.deepEqual(protectedLower.mutations, []);
  });
}

test("overlay preexisting upper-only empty directory is removable above unchanged lower storage", async () => {
  const upper = createMemoryFuseFileSystem();
  const lower = createMemoryFuseFileSystem();
  await mkdirFusePath(upper, "/empty");
  await writeFuseFile(lower, "/sibling", encode("unchanged lower file"));
  const before = await snapshot(lower);
  const overlay = createOverlayFuseFileSystem({ upper, lower: immutable(lower).lower });
  await rmdirFusePath(overlay, "/empty");
  await assert.rejects(statFusePath(overlay, "/empty"), { code: "ENOENT" });
  await assert.rejects(statFusePath(upper, "/empty"), { code: "ENOENT" });
  assert.deepEqual(await snapshot(lower), before);
  await mkdirFusePath(overlay, "/empty");
  await writeFuseFile(overlay, "/empty/new", encode("recreated upper child"));
  assert.deepEqual(await readFuseFile(overlay, "/empty/new"), encode("recreated upper child"));
  assert.deepEqual(await snapshot(lower), before);
});

test("overlay missing backing rmdir refuses without staging or changing namespace", async () => {
  const upper = createMemoryFuseFileSystem();
  const provider = wrapped(upper, {});
  delete provider.rmdir;
  await mkdirFusePath(upper, "/empty");
  const overlay = createOverlayFuseFileSystem({ upper: provider, lower: createMemoryFuseFileSystem() });
  const names = await readFuseDirectory(upper, "/");
  await assert.rejects(rmdirFusePath(overlay, "/empty"), errorCode("ENOTSUP"));
  assert.deepEqual(await readFuseDirectory(upper, "/"), names);
  assert.equal((await statFusePath(overlay, "/empty")).type, "directory");
});

test("overlay rmdir propagates provider errors, cancellation and readonly denial", async () => {
  const upper = createMemoryFuseFileSystem();
  let calls = 0;
  const overlay = createOverlayFuseFileSystem({ upper: wrapped(upper, {
    async rmdir() { calls++; throw new FsError("ENOSPC"); },
  }), lower: createMemoryFuseFileSystem() });
  await mkdirFusePath(overlay, "/empty");
  await assert.rejects(rmdirFusePath(overlay, "/empty"), errorCode("ENOSPC"));
  assert.equal(calls, 1);
  assert.equal((await statFusePath(overlay, "/empty")).type, "directory");
  const reason = new Error("cancel overlay directory removal");
  const controller = new AbortController();
  controller.abort(reason);
  await assert.rejects(rmdirFusePath(overlay, "/empty", { signal: controller.signal }), (error) => error === reason);
  assert.equal(calls, 1);
  const readonly = createOverlayFuseFileSystem({ upper: immutable(upper).lower, lower: createMemoryFuseFileSystem() });
  await assert.rejects(rmdirFusePath(readonly, "/empty"), errorCode("EROFS"));
});

test("overlay rmdir never retries recursive garbage cleanup", async () => {
  const upper = createMemoryFuseFileSystem();
  let cleanupCalls = 0;
  const overlay = createOverlayFuseFileSystem({ upper: wrapped(upper, {
    async removeRecursive() { cleanupCalls++; throw new FsError("EACCES"); },
  }), lower: createMemoryFuseFileSystem() });
  await mkdirFusePath(overlay, "/empty");
  const before = await readFuseDirectory(upper, "/");
  assert.deepEqual(before.map(e => decode(e.name)), ["empty"]);
  cleanupCalls = 0;
  await rmdirFusePath(overlay, "/empty");
  assert.equal(cleanupCalls, 0);
  assert.deepEqual(await readFuseDirectory(upper, "/"), before.filter((entry) => decode(entry.name) !== "empty"));
});
