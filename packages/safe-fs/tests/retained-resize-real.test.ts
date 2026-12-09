import { afterEach, describe, expect, it, vi } from "vitest";
import type { FuseFileSystem } from "../src/contracts/fuse.js";
import { openFuseFile } from "../src/fs/fuse-runtime.js";
import { openRealFuseFileSystem } from "../src/fs/real/fuse.js";
import type { NativeRealBinding } from "../src/native/loader.js";
import { loadNativeSeekBinding } from "../src/node/native-seek.js";
import { nativeRealBinding, nativeRealStat } from "./helpers/native-real-binding.js";

vi.mock("../src/node/native-seek.js", () => ({ loadNativeSeekBinding: vi.fn() }));

const bytes = (name: string) => new TextEncoder().encode(name);
const opened: FuseFileSystem[] = [];
afterEach(async () => { await Promise.all(opened.splice(0).map(fs => fs.destroy())); });

function gate() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

async function fixture() {
  const root = nativeRealStat();
  const stat = nativeRealStat({ dev: 42n, ino: 9007199254740993n, mode: 0o100200,
    size: 3n, blocks: 9007199254740993n, ioBlockSize: 9007199254740995n,
    mtimeSec: 1740000001n, mtimeNsec: 123456789 });
  const binding = {
    ...nativeRealBinding(),
    realSetattr: vi.fn<NativeRealBinding["realSetattr"]>(async (_fd, changes) => {
      if (changes.size !== undefined) Object.assign(stat, { size: changes.size });
      return { errno: 0, stat };
    }),
    realCreate: vi.fn<NativeRealBinding["realCreate"]>(),
    realRetain: vi.fn<NativeRealBinding["realRetain"]>(),
    realUnlink: vi.fn<NativeRealBinding["realUnlink"]>(),
    realRename: vi.fn<NativeRealBinding["realRename"]>(),
  };
  binding.realRoot.mockResolvedValue({ errno: 0, fd: 10, stat: root });
  binding.realLookup.mockResolvedValue({ errno: 0, fd: 11, stat });
  binding.realOpen.mockResolvedValue({ errno: 0, fd: 12 });
  binding.realGetattr.mockImplementation(async fd => ({ errno: 0, stat: fd === 10 ? root : stat }));
  vi.mocked(loadNativeSeekBinding).mockResolvedValue(binding);
  const fs = await openRealFuseFileSystem("/machine");
  opened.push(fs);
  return { fs, binding, stat };
}

describe("retained native FUSE resizing", () => {
  it("opens a write-only description without truncation and retains write authority after chmod", async () => {
    const { fs, binding, stat } = await fixture();
    const entry = await fs.lookup(fs.root, bytes("file"));
    const fh = await fs.open(entry.ino, { access: "write" });
    expect(binding.realOpen).toHaveBeenCalledExactlyOnceWith(11, 1);
    expect(binding.realSetattr).not.toHaveBeenCalled();
    expect((await fs.getattr(entry.ino, fh)).size).toBe(3n);
    await expect(fs.read(entry.ino, fh, 0n, 1)).rejects.toMatchObject({ code: "EBADF" });
    expect(binding.realRead).not.toHaveBeenCalled();
    Object.assign(stat, { mode: 0o100000 });
    binding.realOpen.mockResolvedValue({ errno: 13 });
    expect(await fs.setattr!(entry.ino, { size: 1n }, fh)).toMatchObject({ size: 1n, mode: 0o100000 });
    expect(binding.realSetattr).toHaveBeenCalledExactlyOnceWith(12, { size: 1n });
    expect(binding.realOpen).toHaveBeenCalledTimes(1);
    await expect(fs.setattr!(entry.ino, { size: 2n })).rejects.toMatchObject({ code: "EACCES" });
    expect(binding.realSetattr).toHaveBeenCalledTimes(1);
  });

  it("observes exact metadata on the inode and retained read/write descriptors", async () => {
    const { fs, binding } = await fixture();
    const { ino, attr } = await fs.lookup(fs.root, bytes("file"));
    binding.realOpen.mockResolvedValueOnce({ errno: 0, fd: 12 }).mockResolvedValueOnce({ errno: 0, fd: 13 });
    const writer = await fs.open(ino, { access: "write" });
    const reader = await fs.open(ino, { access: "read" });
    for (const observed of [attr, await fs.getattr(ino), await fs.getattr(ino, writer), await fs.getattr(ino, reader)]) {
      expect(observed).toMatchObject({ ino: 9007199254740993n, allocatedBytes: 9007199254740993n * 512n,
        ioBlockSize: 9007199254740995n, preferredIoBlockSize: 9007199254740995n, mtimeNs: 1740000001123456789n });
    }
    expect(binding.realGetattr.mock.calls).toEqual([[11], [12], [13]]);
    await expect(fs.setattr!(ino, { size: 1n }, reader)).rejects.toMatchObject({ code: "EBADF" });
    await expect(fs.setattr!(fs.root, { size: 1n }, writer)).rejects.toMatchObject({ code: "EBADF" });
    expect(binding.realSetattr).not.toHaveBeenCalled();
  });

  it.each(["rename", "unlink"] as const)("keeps the writer on its inode after %s, replacement and forget", async mutation => {
    const { fs, binding, stat } = await fixture();
    const name = bytes("file");
    const first = await fs.lookup(fs.root, name);
    const fh = await fs.open(first.ino, { access: "write" });
    if (mutation === "rename") {
      binding.realRename.mockResolvedValue({ errno: 0 });
      await fs.rename!(fs.root, name, fs.root, bytes("moved"));
    } else {
      binding.realUnlink.mockResolvedValue({ errno: 0 });
      await fs.unlink!(fs.root, name);
      Object.assign(stat, { nlink: 0n });
    }
    const replacement = nativeRealStat({ ino: 7n, size: 17n, mode: 0o100640 });
    binding.realLookup.mockResolvedValueOnce({ errno: 0, fd: 13, stat: replacement });
    binding.realGetattr.mockImplementation(async fd => ({ errno: 0, stat: fd === 13 ? replacement : stat }));
    const other = await fs.lookup(fs.root, name);
    await fs.forget(first.ino, 1);
    expect(binding.realClose).not.toHaveBeenCalled();
    await fs.setattr!(first.ino, { size: 1n }, fh);
    const attr = await fs.setattr!(first.ino, { size: 5n }, fh);
    expect(attr).toMatchObject({ dev: first.attr.dev, ino: first.attr.ino, size: 5n, nlink: mutation === "unlink" ? 0n : 1n });
    expect((await fs.getattr(other.ino)).size).toBe(17n);
    expect(binding.realSetattr.mock.calls).toEqual([[12, { size: 1n }], [12, { size: 5n }]]);
    expect(binding.realOpen).toHaveBeenCalledTimes(1);
    expect(binding.realLookup).toHaveBeenCalledTimes(2);
    await fs.release(first.ino, fh);
    expect(binding.realClose.mock.calls).toEqual([[12], [11]]);
    await expect(fs.getattr(first.ino)).rejects.toMatchObject({ code: "EBADF" });
  });

  it("dispatches unchanged lengths and the full signed off_t range to the retained FD", async () => {
    const { fs, binding } = await fixture();
    const { ino } = await fs.lookup(fs.root, bytes("file"));
    const fh = await fs.open(ino, { access: "write" });
    await fs.setattr!(ino, { size: 3n }, fh);
    binding.realSetattr.mockResolvedValueOnce({ errno: 27 });
    const maximum = (1n << 63n) - 1n;
    await expect(fs.setattr!(ino, { size: maximum }, fh)).rejects.toMatchObject({ code: "EFBIG" });
    expect(binding.realSetattr.mock.calls).toEqual([[12, { size: 3n }], [12, { size: maximum }]]);
  });

  it.each([-1n, 1n << 63n, 0, 0.5, NaN, Infinity, undefined, "1"])("rejects invalid lengths before resizing: %s", async size => {
    const { fs, binding } = await fixture();
    const { ino } = await fs.lookup(fs.root, bytes("file"));
    const fh = await fs.open(ino, { access: "write" });
    await expect(fs.setattr!(ino, { size: size as bigint }, fh)).rejects.toMatchObject({ code: "EINVAL" });
    expect(binding.realSetattr).not.toHaveBeenCalled();
  });

  it("creates a fresh write-only file with the requested mode and keeps its receipt after a failed resize", async () => {
    const { fs, binding } = await fixture();
    const stat = nativeRealStat({ ino: 9n, mode: 0o100600 });
    binding.realCreate.mockResolvedValueOnce({ errno: 0, fd: 20 });
    binding.realRetain.mockResolvedValueOnce({ errno: 0, fd: 21, stat });
    const entry = await fs.create!(fs.root, bytes("new"), { flag: "ax", access: "write", mode: 0o600 });
    expect(binding.realCreate).toHaveBeenCalledExactlyOnceWith(10, bytes("new"), 0o600, 1);
    expect(entry).toMatchObject({ creation: "created", attr: { size: 0n, mode: 0o100600 } });
    await expect(fs.setattr!(entry.ino, { size: -1n }, entry.fh)).rejects.toMatchObject({ code: "EINVAL" });
    expect(binding.realSetattr).not.toHaveBeenCalled();
    expect(binding.realUnlink).not.toHaveBeenCalled();
    await fs.release(entry.ino, entry.fh);
    await fs.forget(entry.ino, 1);
    expect(binding.realClose.mock.calls).toEqual([[20], [21]]);
  });

  it("opens an existing file without applying requested creation mode or truncating", async () => {
    const { fs, binding } = await fixture();
    binding.realCreate.mockResolvedValueOnce({ errno: 17 });
    const entry = await fs.create!(fs.root, bytes("file"), { flag: "a", access: "write", mode: 0o600 });
    expect(entry).toMatchObject({ creation: "opened", attr: { mode: 0o100200, size: 3n } });
    expect(binding.realOpen).toHaveBeenCalledExactlyOnceWith(11, 1);
    expect(binding.realSetattr).not.toHaveBeenCalled();
  });

  it.each([-1, 0.5, NaN, Infinity, 0o10000])("rejects invalid mode before native creation: %s", async mode => {
    const { fs, binding } = await fixture();
    await expect(fs.create!(fs.root, bytes("new"), { flag: "ax", mode })).rejects.toMatchObject({ code: "EINVAL" });
    expect(binding.realCreate).not.toHaveBeenCalled();
  });

  it("looks up a missing operand without admitting creation and reports virtual permission errors", async () => {
    const { fs, binding } = await fixture();
    binding.realLookup.mockResolvedValueOnce({ errno: 2 });
    await expect(openFuseFile(fs, "/missing", { flag: "r", access: "write" }))
      .rejects.toMatchObject({ code: "ENOENT", path: "/missing" });
    expect(binding.realOpen).not.toHaveBeenCalled();
    expect(binding.realCreate).not.toHaveBeenCalled();
    binding.realOpen.mockResolvedValueOnce({ errno: 13 });
    const error = await openFuseFile(fs, "/file", { flag: "r", access: "write" }).catch(reason => reason);
    expect(error).toMatchObject({ code: "EACCES", path: "/file" });
    expect(error.message).not.toContain("/machine");
    expect(error.cause).toMatchObject({ code: "EACCES", path: undefined });
    expect(error.cause.message).not.toContain("/machine");
    expect(binding.realSetattr).not.toHaveBeenCalled();
    expect(binding.realClose.mock.calls).toEqual([[11]]);
  });

  it("resolves a symlink before dot-dot and sends the resulting inode to the native opener", async () => {
    const { fs, binding, stat } = await fixture();
    const link = nativeRealStat({ ino: 7n, mode: 0o120777 });
    const dir = nativeRealStat({ ino: 8n }), deep = nativeRealStat({ ino: 9n });
    binding.realLookup.mockResolvedValueOnce({ errno: 0, fd: 30, stat: link })
      .mockResolvedValueOnce({ errno: 0, fd: 31, stat: dir })
      .mockResolvedValueOnce({ errno: 0, fd: 32, stat: deep })
      .mockResolvedValueOnce({ errno: 0, fd: 33, stat });
    binding.realReadlink.mockResolvedValueOnce({ errno: 0, bytes: bytes("dir/deep") });
    const file = await openFuseFile(fs, "/link/../file", { flag: "r", access: "write" });
    expect(binding.realLookup.mock.calls).toEqual([[10, bytes("link")], [10, bytes("dir")], [31, bytes("deep")], [31, bytes("file")]]);
    expect(binding.realAccess).toHaveBeenCalledExactlyOnceWith(32, 1);
    expect(binding.realOpen).toHaveBeenCalledExactlyOnceWith(33, 1);
    await fs.setattr!(file.ino, { size: 1n }, file.fh);
    expect(binding.realSetattr).toHaveBeenCalledExactlyOnceWith(12, { size: 1n });
    await file.release();
  });

  it.each(["/blocked/../file", "/blocked/.", "/blocked/..", "/blocked/"])("checks search permission before acquiring through %s", async path => {
    const { fs, binding } = await fixture();
    binding.realLookup.mockResolvedValueOnce({ errno: 0, fd: 20, stat: nativeRealStat({ ino: 2n, mode: 0o040000 }) });
    binding.realAccess.mockResolvedValueOnce({ errno: 13 });
    await expect(openFuseFile(fs, path, { flag: "a", access: "write" })).rejects.toMatchObject({ code: "EACCES", path });
    expect(binding.realAccess).toHaveBeenCalledExactlyOnceWith(20, 1);
    expect(binding.realClose).toHaveBeenCalledExactlyOnceWith(20);
    expect(binding.realCreate).not.toHaveBeenCalled();
    expect(binding.realOpen).not.toHaveBeenCalled();
    expect(binding.realSetattr).not.toHaveBeenCalled();
  });

  it.each(["/file/", "/file//", "/file/nested/"])("rejects a nondirectory prefix before creating or opening %s", async path => {
    const { fs, binding } = await fixture();
    await expect(openFuseFile(fs, path, { flag: "a", access: "write" })).rejects.toMatchObject({ code: "ENOTDIR", path });
    expect(binding.realCreate).not.toHaveBeenCalled();
    expect(binding.realOpen).not.toHaveBeenCalled();
  });

  it.each(["", "/missing/child", "/new/"])("never creates missing parents or directories through %s", async path => {
    const { fs, binding } = await fixture();
    binding.realLookup.mockResolvedValue({ errno: 2 });
    await expect(openFuseFile(fs, path, { flag: "a", access: "write" })).rejects.toMatchObject({ code: "ENOENT" });
    expect(binding.realCreate).not.toHaveBeenCalled();
    expect(binding.realOpen).not.toHaveBeenCalled();
  });

  it("creates a dangling symlink's target inside the retained root", async () => {
    const { fs, binding } = await fixture();
    binding.realLookup.mockResolvedValueOnce({ errno: 0, fd: 30, stat: nativeRealStat({ ino: 7n, mode: 0o120777 }) })
      .mockResolvedValueOnce({ errno: 2 });
    binding.realReadlink.mockResolvedValueOnce({ errno: 0, bytes: bytes("/new") });
    binding.realCreate.mockResolvedValueOnce({ errno: 0, fd: 31 });
    binding.realRetain.mockResolvedValueOnce({ errno: 0, fd: 32, stat: nativeRealStat({ ino: 8n, mode: 0o100600 }) });
    const file = await openFuseFile(fs, "/link", { flag: "a", access: "write", mode: 0o600 });
    expect(binding.realCreate).toHaveBeenCalledExactlyOnceWith(10, bytes("new"), 0o600, 1);
    await fs.setattr!(file.ino, { size: 2n }, file.fh);
    expect(binding.realSetattr).toHaveBeenCalledExactlyOnceWith(31, { size: 2n });
    await file.release();
  });

  it("refuses symlink traversal above a retained root before opening or creating", async () => {
    const { fs, binding } = await fixture();
    binding.realLookup.mockResolvedValueOnce({ errno: 0, fd: 30, stat: nativeRealStat({ ino: 7n, mode: 0o120777 }) });
    binding.realReadlink.mockResolvedValueOnce({ errno: 0, bytes: bytes("../outside/file") });
    await expect(openFuseFile(fs, "/link", { flag: "a", access: "write", root: fs.root }))
      .rejects.toMatchObject({ code: "EACCES", path: "/link" });
    expect(binding.realLookup).toHaveBeenCalledTimes(1);
    expect(binding.realCreate).not.toHaveBeenCalled();
    expect(binding.realOpen).not.toHaveBeenCalled();
  });
});

describe("native resize cancellation and descriptor ownership", () => {
  it("refuses pre-aborted open, getattr and resize before making native calls", async () => {
    const { fs, binding } = await fixture();
    const { ino } = await fs.lookup(fs.root, bytes("file"));
    const options = { signal: AbortSignal.abort(false) };
    await expect(fs.open(ino, { access: "write", ...options })).rejects.toBe(false);
    expect(binding.realOpen).not.toHaveBeenCalled();
    const fh = await fs.open(ino, { access: "write" });
    await expect(fs.getattr(ino, fh, options)).rejects.toBe(false);
    await expect(fs.setattr!(ino, { size: 0n }, fh, options)).rejects.toBe(false);
    expect(binding.realGetattr).not.toHaveBeenCalled();
    expect(binding.realSetattr).not.toHaveBeenCalled();
  });

  it.each([null, false, 0, ""])("drains late open and its failing close before returning the abort reason: %s", async reason => {
    const { fs, binding } = await fixture();
    const { ino } = await fs.lookup(fs.root, bytes("file"));
    const controller = new AbortController();
    const openGate = gate(), closeEntered = gate(), closeGate = gate();
    binding.realOpen.mockImplementationOnce(async () => { await openGate.promise; return { errno: 0, fd: 12 }; });
    binding.realClose.mockImplementationOnce(async () => { closeEntered.resolve(); await closeGate.promise; return { errno: 5 }; });
    let settled = false;
    const pending = fs.open(ino, { access: "write", signal: controller.signal });
    const outcome = pending.then(() => ({ success: true }), error => ({ error })).finally(() => { settled = true; });
    expect(binding.realOpen).toHaveBeenCalledExactlyOnceWith(11, 1);
    controller.abort(reason);
    try {
      expect(binding.realClose).not.toHaveBeenCalled();
      openGate.resolve();
      await closeEntered.promise;
      expect(settled).toBe(false);
    } finally { openGate.resolve(); closeGate.resolve(); }
    expect(await outcome).toEqual({ error: reason });
    expect(binding.realClose.mock.calls).toEqual([[12]]);
    opened.splice(opened.indexOf(fs), 1);
    await expect(fs.destroy()).rejects.toMatchObject({ code: "EIO" });
    expect(binding.realClose.mock.calls.flat().sort()).toEqual([10, 11, 12]);
  });

  it("release drains admitted metadata and resize, preserves a settled mutation, and rejects later calls", async () => {
    const { fs, binding, stat } = await fixture();
    const { ino } = await fs.lookup(fs.root, bytes("file"));
    const fh = await fs.open(ino, { access: "write" });
    await fs.forget(ino, 1);
    const controller = new AbortController();
    const options = { signal: controller.signal };
    const statGate = gate(), resizeGate = gate();
    binding.realGetattr.mockImplementationOnce(async () => { await statGate.promise; return { errno: 0, stat }; });
    binding.realSetattr.mockImplementationOnce(async () => { await resizeGate.promise; return { errno: 0, stat: { ...stat, size: 1n } }; });
    const stating = fs.getattr(ino, fh, options).then(() => ({ success: true }), error => ({ error }));
    const resizing = fs.setattr!(ino, { size: 1n }, fh, options);
    const releases = Promise.all([fs.release(ino, fh), fs.release(ino, fh)]);
    controller.abort(false);
    try {
      await expect(fs.getattr(ino, fh)).rejects.toMatchObject({ code: "EBADF" });
      await expect(fs.setattr!(ino, { size: -1n }, fh)).rejects.toMatchObject({ code: "EBADF" });
      expect(binding.realClose).not.toHaveBeenCalled();
      resizeGate.resolve();
      await expect(resizing).resolves.toMatchObject({ size: 1n });
      expect(binding.realClose).not.toHaveBeenCalled();
    } finally { statGate.resolve(); resizeGate.resolve(); await releases; }
    expect(await stating).toEqual({ error: false });
    expect(binding.realClose.mock.calls).toEqual([[12], [11]]);
  });

  it.each([undefined, null, false, 0, ""])("preserves rejected native operations and drains a failed mutation before release: %s", async reason => {
    const { fs, binding } = await fixture();
    const { ino } = await fs.lookup(fs.root, bytes("file"));
    binding.realOpen.mockRejectedValueOnce(reason);
    await expect(fs.open(ino, { access: "write" })).rejects.toBe(reason);
    const fh = await fs.open(ino, { access: "write" });
    binding.realGetattr.mockRejectedValueOnce(reason);
    await expect(fs.getattr(ino, fh)).rejects.toBe(reason);
    const resizingGate = gate();
    binding.realSetattr.mockImplementationOnce(async () => { await resizingGate.promise; throw reason; });
    const resizing = fs.setattr!(ino, { size: 0n }, fh);
    const outcome = resizing.then(() => ({ success: true }), error => ({ error }));
    binding.realClose.mockRejectedValueOnce(reason);
    const closing = fs.release(ino, fh);
    const concurrent = fs.release(ino, fh);
    try { expect(binding.realClose).not.toHaveBeenCalled(); }
    finally { resizingGate.resolve(); }
    expect(await outcome).toEqual({ error: reason });
    expect(await Promise.allSettled([closing, concurrent])).toEqual([
      { status: "rejected", reason }, { status: "rejected", reason },
    ]);
    expect(binding.realClose.mock.calls).toEqual([[12]]);
  });

  it("releases both retained and open descriptors when native create returns malformed metadata", async () => {
    const { fs, binding, stat } = await fixture();
    binding.realCreate.mockResolvedValueOnce({ errno: 0, fd: 20 });
    binding.realRetain.mockResolvedValueOnce({ errno: 0, fd: 21, stat: { ...stat, ioBlockSize: 0n } });
    await expect(fs.create!(fs.root, bytes("new"), { flag: "wx" })).rejects.toMatchObject({ code: "EIO" });
    expect(binding.realClose.mock.calls).toEqual([[21], [20]]);
    expect(binding.realUnlink).not.toHaveBeenCalled();
  });
});
