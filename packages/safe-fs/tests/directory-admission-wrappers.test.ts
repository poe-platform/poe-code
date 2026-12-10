import assert from "node:assert/strict";
import { onTestFinished, test, vi } from "vitest";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createMountFuseFileSystem } from "../src/fs/mount/index.js";
import { createOverlayFuseFileSystem } from "../src/fs/overlay/index.js";
import { createReadOnlyFuseFileSystem } from "../src/fs/readonly/index.js";
import { createQuotaFuseFileSystem } from "../src/fs/quota/index.js";
import { readFuseDirectory, writeFuseFile } from "../src/fs/fuse-runtime.js";
import { mkdirFusePath, removeFusePath } from "../src/fs/fuse-path-mutations.js";
const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
async function directory(names: readonly string[]) {
  const fs = createMemoryFuseFileSystem();
  for (const name of names) await writeFuseFile(fs, `/${name}`, new Uint8Array());
  onTestFinished(() => fs.destroy());
  return fs;
}

test("readonly rejects oversized native pages before inspecting entries", async () => {
  const backend = await directory([]);
  let inspected = 0;
  const read = vi.spyOn(backend, "readdir").mockImplementation(async (_ino, _dh, _offset, maximum) => ({
    entries: Array.from({ length: maximum + 1 }, () => ({ get name() { inspected++; return Uint8Array.of(97); }, type: "file", nextOffset: 1n })), eof: true,
  }));
  const fs = createReadOnlyFuseFileSystem(backend);
  try {
    await assert.rejects(readFuseDirectory(fs, "/", { maxEntries: 1 }), { code: "EIO" });
    assert.equal(read.mock.calls[0]![3], 2); assert.equal(inspected, 0);
  } finally { await fs.destroy(); }
});

test("readonly preserves native order and validates limits before backend reads", async () => {
  const backend = await directory(["z", "a"]), read = vi.spyOn(backend, "readdir"), fs = createReadOnlyFuseFileSystem(backend);
  try {
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)), ["z", "a"]);
    await assert.rejects(readFuseDirectory(fs, "/", { maxEntries: 0 }), { code: "EFBIG" });
    read.mockClear();
    await assert.rejects(readFuseDirectory(fs, "/", { maxEntries: -1 }), { code: "EINVAL" });
    await assert.rejects(readFuseDirectory(fs, "/", { maxEntries: -1, signal: AbortSignal.abort(false) }), reason => reason === false);
    assert.equal(read.mock.calls.length, 0);
  } finally { await fs.destroy(); }
});

test("readonly pre-aborted enumeration preserves exact reasons without reading", async () => {
  const backend = await directory([]), read = vi.spyOn(backend, "readdir"), fs = createReadOnlyFuseFileSystem(backend);
  try {
    for (const reason of [new Error("cancelled"), false, null, 0, ""]) await assert.rejects(readFuseDirectory(fs, "/", { signal: AbortSignal.abort(reason) }), actual => Object.is(actual, reason));
    assert.equal(read.mock.calls.length, 0);
  } finally { await fs.destroy(); }
});

test("readonly observes cancellation before adopting a backend page", async () => {
  const backend = await directory([]), caller = new AbortController(), fs = createReadOnlyFuseFileSystem(backend);
  const read = vi.spyOn(backend, "readdir").mockImplementation(async () => { caller.abort(false); return { entries: [{ name: Uint8Array.of(97), type: "file", nextOffset: 1n }], eof: true }; });
  try { await assert.rejects(readFuseDirectory(fs, "/", { signal: caller.signal }), actual => actual === false); assert.equal(read.mock.calls.length, 1); }
  finally { await fs.destroy(); }
});

test("quota forwards bounded native directory requests", async () => {
  const backend = await directory([]), read = vi.spyOn(backend, "readdir"), fs = createQuotaFuseFileSystem(backend, { maxBytes: 64 });
  try { assert.deepEqual(await readFuseDirectory(fs, "/", { maxEntries: 0 }), []); assert.equal(read.mock.calls[0]![3], 1); }
  finally { await fs.destroy(); }
});

test("mount counts duplicate mount overrides only once", async () => {
  const root = await directory(["a", "b"]), mounted = await directory([]);
  const fs = createMountFuseFileSystem([{ path: "/", core: root, readOnly: false }, { path: "/b", core: mounted, readOnly: false }]);
  try {
    const entries = await readFuseDirectory(fs, "/", { maxEntries: 2 });
    assert.deepEqual(entries.map(entry => [decode(entry.name), entry.type]).sort(), [["a", "file"], ["b", "directory"]]);
  } finally { await fs.destroy(); }
});

test("mount rejects a distinct synthetic union exceeding the caller limit", async () => {
  const root = await directory(["a"]), mounted = await directory([]);
  const fs = createMountFuseFileSystem([{ path: "/", core: root, readOnly: false }, { path: "/nested/child", core: mounted, readOnly: false }]);
  try {
    await assert.rejects(readFuseDirectory(fs, "/", { maxEntries: 1 }), { code: "EFBIG" });
    await assert.rejects(readFuseDirectory(fs, "/nested", { maxEntries: 0 }), { code: "EFBIG" });
  } finally { await fs.destroy(); }
});

test("overlay enforces the visible entry limit without opening child payloads", async () => {
  const upper = await directory(["a"]), lower = await directory(["b"]);
  const openUpper = vi.spyOn(upper, "open"), openLower = vi.spyOn(lower, "open");
  const fs = createOverlayFuseFileSystem({ upper, lower });
  try {
    await assert.rejects(readFuseDirectory(fs, "/", { maxEntries: 1 }), { code: "EFBIG" });
    assert.equal(openUpper.mock.calls.length + openLower.mock.calls.length, 0);
  } finally { await fs.destroy(); }
});

test("overlay duplicate names fit one visible entry and whiteouts remain private", async () => {
  const upper = await directory(["a"]), lower = await directory(["a", "hidden"]), fs = createOverlayFuseFileSystem({ upper, lower });
  try {
    await removeFusePath(fs, "/hidden");
    assert.deepEqual((await readFuseDirectory(fs, "/", { maxEntries: 1 })).map(entry => decode(entry.name)), ["a"]);
    assert.deepEqual((await readFuseDirectory(lower, "/")).map(entry => decode(entry.name)), ["a", "hidden"]);
  } finally { await fs.destroy(); }
});

test("overlay opaque directories do not enumerate lower entries", async () => {
  const upper = await directory([]), lower = await directory([]);
  await mkdirFusePath(lower, "/dir"); await writeFuseFile(lower, "/dir/a", new Uint8Array());
  const fs = createOverlayFuseFileSystem({ upper, lower });
  try {
    await removeFusePath(fs, "/dir", { recursive: true }); await mkdirFusePath(fs, "/dir");
    const read = vi.spyOn(lower, "readdir");
    assert.deepEqual(await readFuseDirectory(fs, "/dir", { maxEntries: 0 }), []);
    assert.equal(read.mock.calls.length, 0);
  } finally { await fs.destroy(); }
});

for (const wrapper of ["mount", "overlay"] as const) test(`${wrapper} rejects oversized native pages before inspecting them`, async () => {
  const backend = await directory(["a"]), lower = await directory([]);
  let inspected = 0;
  backend.readdir = async (_ino, _dh, _offset, maximum) => ({ entries: Array.from({ length: maximum + 1 }, () => ({ get name() { inspected++; return Uint8Array.of(97); }, type: "file", nextOffset: 1n })), eof: true });
  const fs = wrapper === "mount" ? createMountFuseFileSystem([{ path: "/", core: backend, readOnly: false }]) : createOverlayFuseFileSystem({ upper: backend, lower });
  try { await assert.rejects(readFuseDirectory(fs, "/", { maxEntries: 1 }), { code: "EIO" }); assert.equal(inspected, 0); }
  finally { await fs.destroy(); }
});

for (const wrapper of ["mount", "overlay", "readonly"] as const) test(`${wrapper} preserves cancellation before over-limit page publication`, async () => {
  const backend = await directory([]), lower = await directory([]), caller = new AbortController();
  backend.readdir = async () => { caller.abort(null); return { entries: [{ name: Uint8Array.of(97), type: "file", nextOffset: 1n }], eof: true }; };
  const fs = wrapper === "mount" ? createMountFuseFileSystem([{ path: "/", core: backend, readOnly: false }]) : wrapper === "overlay" ? createOverlayFuseFileSystem({ upper: backend, lower }) : createReadOnlyFuseFileSystem(backend);
  try { await assert.rejects(readFuseDirectory(fs, "/", { maxEntries: 0, signal: caller.signal }), reason => reason === null); }
  finally { await fs.destroy(); }
});

test("directory sync delegates backed mounts and rejects synthetic and overlay namespaces", async () => {
  const backing = await directory([]), upper = await directory([]), lower = await directory([]);
  const sync = vi.spyOn(backing, "fsyncdir");
  const overlay = createOverlayFuseFileSystem({ upper, lower });
  const mounted = createMountFuseFileSystem([{ path: "/", core: backing, readOnly: false },
    { path: "/synthetic/overlay", core: overlay, readOnly: false }]);
  try {
    const root = await mounted.opendir(mounted.root);
    await mounted.fsyncdir!(mounted.root, root, false);
    assert.equal(sync.mock.calls.length, 1);
    assert.equal(sync.mock.calls[0]![0], backing.root);
    assert.equal(sync.mock.calls[0]![2], false);
    const synthetic = await mounted.lookup(mounted.root, new TextEncoder().encode("synthetic"));
    const overlayRoot = await mounted.lookup(synthetic.ino, new TextEncoder().encode("overlay"));
    for (const { ino } of [synthetic, overlayRoot]) {
      const dh = await mounted.opendir(ino);
      await assert.rejects(mounted.fsyncdir!(ino, dh, true), { code: "ENOTSUP" });
      await assert.rejects(mounted.fsyncdir!(mounted.root, dh, true), { code: "EBADF" });
      await mounted.releasedir(ino, dh);
    }
    assert.equal(sync.mock.calls.length, 1);
    await mounted.forget(overlayRoot.ino, 1);
    await mounted.forget(synthetic.ino, 1);
    await mounted.releasedir(mounted.root, root);
  } finally { await mounted.destroy(); await overlay.destroy(); }
});
