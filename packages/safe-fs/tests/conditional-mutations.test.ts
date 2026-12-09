import assert from "node:assert/strict";
import { onTestFinished, test } from "vitest";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createMountFuseFileSystem } from "../src/fs/mount/index.js";
import { createDeviceFuseFileSystem } from "../src/fs/devices/index.js";
import { createReadOnlyFuseFileSystem } from "../src/fs/readonly/index.js";
import { createQuotaFuseFileSystem } from "../src/fs/quota/index.js";
import { scopeFuseFileSystem } from "../src/fs/fuse-scoped.js";
import type { FuseFileSystem, FuseRevision, FuseInode } from "../src/contracts/fuse.js";
import { toByteSource } from "../src/contracts/io.js";
import { mkdirFusePath, renameFusePath, removeFusePath } from "../src/fs/fuse-path-mutations.js";
import { resolveFusePath, openFuseFile, readFuseFile, writeFuseFile, statFusePath } from "../src/fs/fuse-runtime.js";
const bytes = (text: string) => new TextEncoder().encode(text);

function fixture(kind: "memory" | "scope" | "mount" | "devices" = "memory", options = {}) {
  const memory = createMemoryFuseFileSystem(options);
  const fs = kind === "scope" ? scopeFuseFileSystem(memory, () => {}, new AbortController().signal)
    : kind === "mount" ? createMountFuseFileSystem([{ path: "/", core: memory, readOnly: false }])
    : kind === "devices" ? createDeviceFuseFileSystem(memory) : memory;
  onTestFinished(async () => { if (fs !== memory) await fs.destroy(); await memory.destroy(); });
  return { memory, fs };
}

for (const kind of ["scope", "mount", "devices"] as const) for (const guarded of [false, true]) test(`${kind} creates and publishes new native entries with absence guards=${guarded}`, async () => {
  const { memory, fs } = fixture(kind);
  await mkdirFusePath(fs, "/work");
  const parent = await resolveFusePath(fs, "/work");
  try {
    const controls = guarded ? { ancestors: parent.ancestors } : {};
    const file = await fs.publish!(parent.ino, bytes("file"), toByteSource(Uint8Array.of(1)), { expected: null, ...controls });
    const directory = await fs.mkdir!(parent.ino, bytes("directory"), 0o755, { entries: [{ parent: parent.ino, name: bytes("directory"), expected: null }], ...controls });
    const published = await fs.publish!(parent.ino, bytes("published"), toByteSource(Uint8Array.of(2)), { expected: null, ...controls });
    try {
      assert.deepEqual(await readFuseFile(memory, "/work/published"), Uint8Array.of(2));
      await fs.unlink!(parent.ino, bytes("file"), { expected: file.attr.revision!, ...controls });
      await assert.rejects(statFusePath(memory, "/work/file"), { code: "ENOENT" });
      assert.equal((await statFusePath(memory, "/work/directory")).type, "directory");
    } finally { await fs.forget(file.ino, 1); await fs.forget(directory.ino, 1); await fs.forget(published.ino, 1); }
  } finally { await parent.forget(); }
});

for (const kind of ["memory", "mount", "devices"] as const) test(`conditional raw append and removal preserve committed revisions through ${kind}`, async () => {
  const { memory, fs } = fixture(kind);
  const name = bytes("file");
  const first = await fs.publish!(fs.root, name, toByteSource(Uint8Array.of(0xc3)), { expected: null, mode: 0o600 });
  try {
    await assert.rejects(fs.publish!(fs.root, name, toByteSource(Uint8Array.of(9)), { expected: null }), { code: "EEXIST" });
    const fh = await fs.open(first.ino, { access: "write" });
    try {
      const appended = await fs.append!(first.ino, fh, Uint8Array.of(0, 255), { entries: [{ parent: fs.root, name, expected: first.attr.revision! }] });
      assert.equal(appended.count, 2);
      const second = await fs.getattr(first.ino, fh);
      assert.notEqual(second.revision, first.attr.revision);
      assert.equal(second.mode! & 0o777, 0o600);
      assert.deepEqual(await readFuseFile(memory, "/file"), Uint8Array.of(0xc3, 0, 255));
      await assert.rejects(fs.unlink!(fs.root, name, { expected: first.attr.revision! }), { code: "EAGAIN" });
      await fs.unlink!(fs.root, name, { expected: second.revision! });
      await assert.rejects(statFusePath(memory, "/file"), { code: "ENOENT" });
    } finally { await fs.release(first.ino, fh); }
  } finally { await fs.forget(first.ino, 1); }
});

test("conditional publication rejects stale revisions even with matching size and timestamps", async () => {
  const { fs } = fixture();
  await writeFuseFile(fs, "/file", Uint8Array.of(1));
  const before = await statFusePath(fs, "/file");
  await writeFuseFile(fs, "/file", Uint8Array.of(2));
  await assert.rejects(fs.publish!(fs.root, bytes("file"), toByteSource(Uint8Array.of(3)), { expected: before.revision!, mtimeNs: before.mtimeNs! }), { code: "EAGAIN" });
  assert.deepEqual(await readFuseFile(fs, "/file"), Uint8Array.of(2));
});

test("conditional output cannot follow a replaced parent or adopt a replacement file", async () => {
  const { fs } = fixture();
  await mkdirFusePath(fs, "/work");
  await writeFuseFile(fs, "/work/file", Uint8Array.of(1));
  const parent = await resolveFusePath(fs, "/work"), file = await openFuseFile(fs, "/work/file", { flag: "r", access: "readwrite" });
  try {
    await renameFusePath(fs, "/work", "/held");
    await mkdirFusePath(fs, "/work");
    await writeFuseFile(fs, "/work/file", Uint8Array.of(9));
    const guards = { ancestors: parent.ancestors, entries: [{ parent: parent.ino, name: bytes("file"), expected: file.attr.revision! }] };
    await assert.rejects(fs.append!(file.ino, file.fh, Uint8Array.of(2), guards), { code: "EAGAIN" });
    await assert.rejects(fs.unlink!(parent.ino, bytes("file"), { ...guards, expected: file.attr.revision! }), { code: "EAGAIN" });
    assert.deepEqual(await readFuseFile(fs, "/work/file"), Uint8Array.of(9));
    assert.deepEqual(await readFuseFile(fs, "/held/file"), Uint8Array.of(1));
  } finally { await parent.forget(); await file.release(); }
});

test("conditional file-size failure preserves original bytes and revision", async () => {
  const { fs } = fixture("memory", { maxFileBytes: 2 });
  await writeFuseFile(fs, "/file", Uint8Array.of(1, 2));
  const file = await openFuseFile(fs, "/file", { flag: "r", access: "readwrite" });
  try {
    await assert.rejects(fs.append!(file.ino, file.fh, Uint8Array.of(3), { ancestors: file.ancestors }), { code: "EFBIG" });
    assert.equal((await statFusePath(fs, "/file")).revision, file.attr.revision);
    assert.deepEqual(await readFuseFile(fs, "/file"), Uint8Array.of(1, 2));
  } finally { await file.release(); }
});

test("foreign revisions and parent tokens refuse before mutation", async () => {
  const { fs } = fixture();
  await writeFuseFile(fs, "/file", Uint8Array.of(1));
  await assert.rejects(fs.publish!(fs.root, bytes("file"), toByteSource(Uint8Array.of(2)), { expected: {} as FuseRevision }), { code: "EAGAIN" });
  await assert.rejects(fs.unlink!({} as FuseInode, bytes("file")), { code: "EBADF" });
  assert.deepEqual(await readFuseFile(fs, "/file"), Uint8Array.of(1));
});

test("readonly publication refuses and quota publication enforces its budget", async () => {
  const { fs } = fixture();
  const readonly = createReadOnlyFuseFileSystem(fs), quota = createQuotaFuseFileSystem(fs, { maxBytes: 1 });
  try {
    await assert.rejects(readonly.publish!(readonly.root, bytes("file"), toByteSource(Uint8Array.of(1)), { expected: null }), { code: "EROFS" });
    await assert.rejects(quota.publish!(quota.root, bytes("file"), toByteSource(Uint8Array.of(1, 2)), { expected: null }), { code: "ENOSPC" });
    await assert.rejects(statFusePath(fs, "/file"), { code: "ENOENT" });
    const published = await quota.publish!(quota.root, bytes("file"), toByteSource(Uint8Array.of(1)), { expected: null });
    await quota.unlink!(quota.root, bytes("file"), { expected: published.attr.revision! });
    await quota.forget(published.ino, 1);
  } finally { await readonly.destroy(); await quota.destroy(); }
});

test("composed views refuse publication when the native publisher is missing", async () => {
  for (const kind of ["scope", "mount", "devices"] as const) {
    const { memory } = fixture();
    const incomplete: FuseFileSystem = { ...memory };
    delete incomplete.publish;
    const fs = kind === "scope" ? scopeFuseFileSystem(incomplete, () => {}, new AbortController().signal)
      : kind === "mount" ? createMountFuseFileSystem([{ path: "/", core: incomplete, readOnly: false }]) : createDeviceFuseFileSystem(incomplete);
    try {
      let consumed = false;
      const source = (async function* () { consumed = true; yield Uint8Array.of(1); })();
      if (fs.publish) await assert.rejects(fs.publish(fs.root, bytes("file"), source, { expected: null }), { code: "ENOTSUP" });
      assert.equal(consumed, false);
      await assert.rejects(statFusePath(memory, "/file"), { code: "ENOENT" });
    } finally { await fs.destroy(); }
  }
});

test("scoped publication preserves its committed receipt after cancellation", async () => {
  const { memory } = fixture(), controller = new AbortController();
  const publish = memory.publish!;
  memory.publish = async (...args) => { const receipt = await publish(...args); controller.abort(false); return receipt; };
  const scoped = scopeFuseFileSystem(memory, () => {}, controller.signal);
  try {
    const receipt = await scoped.publish!(scoped.root, bytes("file"), toByteSource(Uint8Array.of(1)), { expected: null });
    assert.equal(controller.signal.aborted, true);
    assert.ok(receipt.attr.revision);
    await scoped.forget(receipt.ino, 1);
    assert.deepEqual(await readFuseFile(memory, "/file"), Uint8Array.of(1));
  } finally { await scoped.destroy(); }
});

for (const replace of [false, true]) test(`owned tree cleanup survives cancelled scope and preserves replacements=${replace}`, async () => {
  const { memory } = fixture(), controller = new AbortController();
  let charges = 0;
  const scoped = scopeFuseFileSystem(memory, () => { charges++; }, controller.signal);
  const owned = await scoped.mkdir!(scoped.root, bytes("owned"), 0o755, { ownCleanup: true });
  assert.ok(owned.cleanup);
  await writeFuseFile(scoped, "/owned/data", Uint8Array.of(42));
  const before = charges;
  controller.abort(false);
  if (replace) {
    await removeFusePath(memory, "/owned", { recursive: true });
    await mkdirFusePath(memory, "/owned");
    await writeFuseFile(memory, "/owned/data", Uint8Array.of(7));
    await assert.rejects(owned.cleanup.remove(), { code: "EAGAIN" });
    assert.deepEqual(await readFuseFile(memory, "/owned/data"), Uint8Array.of(7));
  } else {
    await owned.cleanup.remove();
    await assert.rejects(statFusePath(memory, "/owned"), { code: "ENOENT" });
  }
  // Cleanup is separately acquired, one-shot authority, independent of the scope.
  assert.equal(charges, before);
  if (replace) await assert.rejects(owned.cleanup.remove(), { code: "EAGAIN" });
  else await owned.cleanup.remove();
  await scoped.forget(owned.ino, 1); await scoped.destroy();
});
