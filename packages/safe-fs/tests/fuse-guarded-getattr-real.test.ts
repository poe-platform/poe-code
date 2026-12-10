import assert from "node:assert/strict";
import { constants } from "node:os";
import { test, vi } from "vitest";
import { openRealFuseFileSystem } from "../src/fs/real/fuse.js";
import { loadNativeSeekBinding } from "../src/node/native-seek.js";
import type { FuseRevision } from "../src/contracts/fuse.js";
import type { NativeRealBinding } from "../src/native/loader.js";
import { nativeRealBinding, nativeRealStat } from "./helpers/native-real-binding.js";

vi.mock("../src/node/native-seek.js", () => ({ loadNativeSeekBinding: vi.fn() }));
const bytes = (text: string) => new TextEncoder().encode(text);

test("real guarded metadata observes the retained handle descriptor after lookup retirement", async () => {
  const binding = nativeRealBinding();
  let stat = nativeRealStat({ ino: 2n, mode: 0o100600, size: 6n });
  binding.realLookup.mockResolvedValue({ errno: 0, fd: 11, stat });
  binding.realOpen.mockResolvedValue({ errno: 0, fd: 12, stat });
  binding.realGetattr.mockImplementation(async fd => ({ errno: 0, stat: fd === 12 ? stat : nativeRealStat() }));
  vi.mocked(loadNativeSeekBinding).mockResolvedValue(binding);
  const fs = await openRealFuseFileSystem("/machine");
  try {
    const file = await fs.lookup(fs.root, new TextEncoder().encode("file"));
    const fh = await fs.open(file.ino);
    const before = await fs.getattr(file.ino, fh);
    assert.ok(before.revision);
    await fs.forget(file.ino, 1);
    assert.deepEqual(await fs.getattr(file.ino, fh), before);
    await assert.rejects(fs.getattr(file.ino, fh, { expected: before.revision }), { code: "ENOTSUP" });
    stat = { ...stat, ctimeNsec: 1 };
    await assert.rejects(fs.getattr(file.ino, fh, { expected: before.revision }), { code: "EAGAIN" });
    await assert.rejects(fs.getattr(file.ino, fh, { expected: {} as FuseRevision }), { code: "EAGAIN" });
    assert.equal(binding.realLookup.mock.calls.length, 1);
    assert.ok(binding.realGetattr.mock.calls.every(([fd]) => fd === 12));
    await fs.release(file.ino, fh);
    await assert.rejects(fs.getattr(file.ino, fh, { expected: before.revision }), { code: "EBADF" });
  } finally { await fs.destroy(); }
});

test.each(["write", "append", "setattr", "truncate-create"])("real %s cannot validate a receipt from unchanged native timestamps", async operation => {
  let stat = nativeRealStat({ ino: 2n, mode: 0o100600, size: operation === "truncate-create" ? 0n : 6n });
  const binding = {
    ...nativeRealBinding(),
    realWrite: vi.fn<NativeRealBinding["realWrite"]>(async (_fd, _offset, data) => ({ errno: 0, count: data.length })),
    realAppend: vi.fn<NativeRealBinding["realAppend"]>(async (_fd, data) => {
      stat = { ...stat, size: stat.size + BigInt(data.length) };
      return { errno: 0, count: data.length, position: stat.size };
    }),
    realSetattr: vi.fn<NativeRealBinding["realSetattr"]>(async () => ({ errno: 0, stat })),
    realCreate: vi.fn<NativeRealBinding["realCreate"]>(async () => ({ errno: constants.errno.EEXIST })),
  };
  binding.realLookup.mockResolvedValue({ errno: 0, fd: 11, stat });
  binding.realOpen.mockResolvedValue({ errno: 0, fd: 12 });
  binding.realGetattr.mockImplementation(async () => ({ errno: 0, stat }));
  vi.mocked(loadNativeSeekBinding).mockResolvedValue(binding);
  const fs = await openRealFuseFileSystem("/machine");
  try {
    const file = await fs.lookup(fs.root, bytes("file"));
    const fh = await fs.open(file.ino, { access: "readwrite" });
    const before = await fs.getattr(file.ino, fh);
    assert.ok(before.revision);
    if (operation === "write") assert.equal(await fs.write!(file.ino, fh, 0n, bytes("after!")), 6);
    else if (operation === "append") assert.deepEqual(await fs.append!(file.ino, fh, bytes("after!")), { count: 6, position: 12n });
    else if (operation === "setattr") await fs.setattr!(file.ino, { mode: 0o600 }, fh);
    else await fs.create!(fs.root, bytes("file"), { flag: "w" });
    await assert.rejects(fs.getattr(file.ino, fh, { expected: before.revision }), { code: operation === "append" || operation === "write" ? "EAGAIN" : "ENOTSUP" });
    const current = await fs.getattr(file.ino, fh);
    assert.ok(current.revision);
    await assert.rejects(fs.getattr(file.ino, fh, { expected: current.revision }), { code: "ENOTSUP" });
  } finally { await fs.destroy(); }
});

test("real guarded metadata refuses aliases and unlinked handles after all lookups are forgotten", async () => {
  let stat = nativeRealStat({ ino: 2n, mode: 0o100600, size: 6n, nlink: 2n });
  const binding = {
    ...nativeRealBinding(),
    realWrite: vi.fn<NativeRealBinding["realWrite"]>(async () => ({ errno: 0, count: 6 })),
    realUnlink: vi.fn<NativeRealBinding["realUnlink"]>(async () => {
      stat = { ...stat, nlink: stat.nlink - 1n };
      return { errno: 0 };
    }),
  };
  binding.realLookup.mockResolvedValueOnce({ errno: 0, fd: 11, stat }).mockResolvedValueOnce({ errno: 0, fd: 13, stat });
  binding.realOpen.mockResolvedValue({ errno: 0, fd: 12 });
  binding.realGetattr.mockImplementation(async () => ({ errno: 0, stat }));
  vi.mocked(loadNativeSeekBinding).mockResolvedValue(binding);
  const fs = await openRealFuseFileSystem("/machine");
  try {
    const file = await fs.lookup(fs.root, bytes("file"));
    const alias = await fs.lookup(fs.root, bytes("alias"));
    assert.equal(file.ino, alias.ino);
    const fh = await fs.open(file.ino, { access: "readwrite" });
    assert.ok(alias.attr.revision);
    await fs.write!(file.ino, fh, 0n, bytes("after!"));
    await assert.rejects(fs.getattr(alias.ino, undefined, { expected: alias.attr.revision }), { code: "EAGAIN" });
    await fs.unlink!(fs.root, bytes("file"));
    await fs.unlink!(fs.root, bytes("alias"));
    await fs.forget(file.ino, 2);
    const retained = await fs.getattr(file.ino, fh);
    assert.equal(retained.nlink, 0n);
    assert.ok(retained.revision);
    await assert.rejects(fs.getattr(file.ino, fh, { expected: alias.attr.revision }), { code: "EAGAIN" });
    await fs.write!(file.ino, fh, 0n, bytes("again!"));
    await assert.rejects(fs.getattr(file.ino, fh, { expected: retained.revision }), { code: "EAGAIN" });
    assert.equal(binding.realGetattr.mock.lastCall![0], 12);
    assert.equal(binding.realLookup.mock.calls.length, 2);
    assert.equal((await fs.getattr(file.ino, fh)).size, 6n);
  } finally { await fs.destroy(); }
});

test.each(["zero-byte", "zero-count", "failed", "cancelled", "committed-then-cancelled"])("real %s writes preserve native outcomes and metadata", async outcome => {
  const stat = nativeRealStat({ ino: 2n, mode: 0o100600, size: 6n });
  const controller = new AbortController();
  const binding = {
    ...nativeRealBinding(),
    realWrite: vi.fn<NativeRealBinding["realWrite"]>(async () => {
      if (outcome === "committed-then-cancelled") { controller.abort(false); return { errno: 0, count: 6 }; }
      return { errno: outcome === "failed" ? constants.errno.EIO : 0, count: 0 };
    }),
  };
  binding.realLookup.mockResolvedValue({ errno: 0, fd: 11, stat });
  binding.realOpen.mockResolvedValue({ errno: 0, fd: 12 });
  binding.realGetattr.mockResolvedValue({ errno: 0, stat });
  vi.mocked(loadNativeSeekBinding).mockResolvedValue(binding);
  const fs = await openRealFuseFileSystem("/machine");
  try {
    const file = await fs.lookup(fs.root, bytes("file"));
    const fh = await fs.open(file.ino, { access: "readwrite" });
    const before = await fs.getattr(file.ino, fh);
    assert.ok(before.revision);
    if (outcome === "cancelled") controller.abort(false);
    const writing = fs.write!(file.ino, fh, 0n, bytes(outcome === "zero-byte" ? "" : "after!"),
      { signal: controller.signal });
    if (outcome === "failed") await assert.rejects(writing, { code: "EIO" });
    else if (outcome === "cancelled") {
      await assert.rejects(writing, error => error === false);
      assert.equal(binding.realWrite.mock.calls.length, 0);
    } else assert.equal(await writing, outcome === "committed-then-cancelled" ? 6 : 0);
    assert.deepEqual(await fs.getattr(file.ino, fh), before);
    await assert.rejects(fs.getattr(file.ino, fh, { expected: before.revision }), { code: outcome === "committed-then-cancelled" ? "EAGAIN" : "ENOTSUP" });
  } finally { await fs.destroy(); }
});

test("real guarded metadata cannot certify same-stat content changed outside the adapter", async () => {
  const stat = nativeRealStat({ ino: 2n, mode: 0o100600, size: 6n });
  const binding = nativeRealBinding();
  binding.realLookup.mockResolvedValue({ errno: 0, fd: 11, stat });
  binding.realOpen.mockResolvedValue({ errno: 0, fd: 12 });
  binding.realGetattr.mockResolvedValue({ errno: 0, stat });
  binding.realRead.mockResolvedValueOnce({ errno: 0, bytes: bytes("before") }).mockResolvedValueOnce({ errno: 0, bytes: bytes("after!") });
  vi.mocked(loadNativeSeekBinding).mockResolvedValue(binding);
  const fs = await openRealFuseFileSystem("/machine");
  try {
    const file = await fs.lookup(fs.root, bytes("file"));
    const fh = await fs.open(file.ino);
    const before = await fs.getattr(file.ino, fh);
    assert.ok(before.revision);
    assert.deepEqual(await fs.read(file.ino, fh, 0n, 6), bytes("before"));
    assert.deepEqual(await fs.read(file.ino, fh, 0n, 6), bytes("after!"));
    await assert.rejects(fs.getattr(file.ino, fh, { expected: before.revision }), { code: "ENOTSUP" });
  } finally { await fs.destroy(); }
});

test.each(["matching", "stale"])("real guarded metadata preserves native errors and cancellation over %s validation", async receipt => {
  const binding = nativeRealBinding();
  vi.mocked(loadNativeSeekBinding).mockResolvedValue(binding);
  const fs = await openRealFuseFileSystem("/machine");
  try {
    const expected = receipt === "matching" ? (await fs.getattr(fs.root)).revision : {} as FuseRevision;
    assert.ok(expected);
    for (const code of ["EIO", "EACCES", "ENOENT"] as const) {
      binding.realGetattr.mockResolvedValue({ errno: constants.errno[code] });
      await assert.rejects(fs.getattr(fs.root, undefined, { expected }), { code });
    }
    binding.realGetattr.mockClear();
    await assert.rejects(fs.getattr(fs.root, undefined, { expected, signal: AbortSignal.abort(false) }), error => error === false);
    assert.equal(binding.realGetattr.mock.calls.length, 0);
    const controller = new AbortController();
    binding.realGetattr.mockImplementation(async () => {
      controller.abort(false);
      return { errno: 0, stat: nativeRealStat() };
    });
    await assert.rejects(fs.getattr(fs.root, undefined, { expected, signal: controller.signal }), error => error === false);
  } finally { await fs.destroy(); }
});

for (const operation of ["write", "append"] as const) {
  test(`real ${operation} invalidates frozen-metadata receipts only after bytes commit`, async () => {
    const stat = nativeRealStat({ ino: 2n, mode: 0o100600, size: 6n });
    const binding = {
      ...nativeRealBinding(),
      realWrite: vi.fn<NativeRealBinding["realWrite"]>(async () => ({ errno: 0, count: 6 })),
      realAppend: vi.fn<NativeRealBinding["realAppend"]>(async () => ({ errno: 0, count: 6, position: 12n })),
    };
    binding.realLookup.mockResolvedValue({ errno: 0, fd: 11, stat });
    binding.realOpen.mockResolvedValue({ errno: 0, fd: 12, stat });
    binding.realGetattr.mockResolvedValue({ errno: 0, stat });
    vi.mocked(loadNativeSeekBinding).mockResolvedValue(binding);
    const fs = await openRealFuseFileSystem("/machine");
    try {
      const file = await fs.lookup(fs.root, new TextEncoder().encode("file"));
      const fh = await fs.open(file.ino, { access: "readwrite" });
      await fs.forget(file.ino, 1);
      const before = (await fs.getattr(file.ino, fh)).revision!;
      const mutate = (bytes: Uint8Array, signal?: AbortSignal) => operation === "write"
        ? fs.write!(file.ino, fh, 0n, bytes, signal ? { signal } : {})
        : fs.append!(file.ino, fh, bytes, signal ? { signal } : {});
      const native = operation === "write" ? binding.realWrite : binding.realAppend;
      native.mockResolvedValueOnce({ errno: 0, count: 0, position: 6n });
      await mutate(new Uint8Array());
      assert.equal((await fs.getattr(file.ino, fh)).revision, before);
      native.mockResolvedValueOnce({ errno: 0, count: 0, position: 6n });
      await mutate(new Uint8Array(6));
      assert.equal((await fs.getattr(file.ino, fh)).revision, before);
      native.mockResolvedValueOnce({ errno: 5, count: 0, position: 6n });
      await assert.rejects(mutate(new Uint8Array(6)), { code: "EIO" });
      const controller = new AbortController();
      controller.abort();
      await assert.rejects(mutate(new Uint8Array(6), controller.signal));
      assert.equal((await fs.getattr(file.ino, fh)).revision, before);
      // A successful short write still changes content, even if cancellation
      // arrives after the native operation has committed.
      const committed = new AbortController();
      native.mockImplementationOnce(async () => {
        committed.abort();
        return { errno: 0, count: 3, position: 9n };
      });
      await mutate(new Uint8Array(6), committed.signal);
      await assert.rejects(fs.getattr(file.ino, fh, { expected: before }), { code: "EAGAIN" });
      const fresh = (await fs.getattr(file.ino, fh)).revision!;
      assert.equal((await fs.getattr(file.ino, fh)).revision, fresh);
      await assert.rejects(fs.getattr(file.ino, fh, { expected: fresh }), { code: "ENOTSUP" });
      await fs.release(file.ino, fh);
    } finally { await fs.destroy(); }
  });
}

test("real resize snapshots distinguish size changes without clock changes", async () => {
  let stat = nativeRealStat({ ino: 2n, mode: 0o100600, size: 6n });
  const binding = {
    ...nativeRealBinding(),
    realSetattr: vi.fn<NativeRealBinding["realSetattr"]>(async (_fd, changes) => {
      stat = { ...stat, size: changes.size ?? stat.size };
      return { errno: 0, stat };
    }),
  };
  binding.realLookup.mockResolvedValue({ errno: 0, fd: 11, stat });
  binding.realOpen.mockResolvedValue({ errno: 0, fd: 12, stat });
  binding.realGetattr.mockImplementation(async () => ({ errno: 0, stat }));
  vi.mocked(loadNativeSeekBinding).mockResolvedValue(binding);
  const fs = await openRealFuseFileSystem("/machine");
  try {
    const file = await fs.lookup(fs.root, new TextEncoder().encode("file"));
    const fh = await fs.open(file.ino, { access: "readwrite" });
    const before = (await fs.getattr(file.ino, fh)).revision!;
    assert.equal((await fs.setattr!(file.ino, {}, fh)).revision, before);
    assert.equal((await fs.setattr!(file.ino, { size: 6n }, fh)).revision, before);
    const smaller = await fs.setattr!(file.ino, { size: 3n }, fh);
    assert.notEqual(smaller.revision, before);
    const restored = await fs.setattr!(file.ino, { size: 6n }, fh);
    assert.notEqual(restored.revision, smaller.revision);
    await assert.rejects(fs.getattr(file.ino, fh, { expected: before }), { code: "EAGAIN" });
    assert.equal((await fs.getattr(file.ino, fh)).revision, restored.revision);
    await assert.rejects(fs.getattr(file.ino, fh, { expected: restored.revision! }), { code: "ENOTSUP" });
    await fs.release(file.ino, fh);
  } finally { await fs.destroy(); }
});
