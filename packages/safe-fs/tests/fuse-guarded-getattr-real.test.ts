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
    await assert.rejects(fs.getattr(file.ino, fh, { expected: before.revision }), { code: operation === "append" ? "EAGAIN" : "ENOTSUP" });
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
    await assert.rejects(fs.getattr(alias.ino, undefined, { expected: alias.attr.revision }), { code: "ENOTSUP" });
    await fs.unlink!(fs.root, bytes("file"));
    await fs.unlink!(fs.root, bytes("alias"));
    await fs.forget(file.ino, 2);
    const retained = await fs.getattr(file.ino, fh);
    assert.equal(retained.nlink, 0n);
    assert.ok(retained.revision);
    await assert.rejects(fs.getattr(file.ino, fh, { expected: alias.attr.revision }), { code: "EAGAIN" });
    await fs.write!(file.ino, fh, 0n, bytes("again!"));
    await assert.rejects(fs.getattr(file.ino, fh, { expected: retained.revision }), { code: "ENOTSUP" });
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
    await assert.rejects(fs.getattr(file.ino, fh, { expected: before.revision }), { code: "ENOTSUP" });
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
