import { afterEach, expect, it, vi } from "vitest";
import { openRealFuseFileSystem } from "../src/fs/real/fuse.js";
import { loadNativeSeekBinding } from "../src/node/native-seek.js";
import { readFuseFile, readFuseFileStream } from "../src/fs/fuse-runtime.js";
import { nativeRealBinding, nativeRealStat } from "./helpers/native-real-binding.js";
import type { FuseFileSystem } from "../src/contracts/fuse.js";
import type { NativeRealResult } from "../src/native/loader.js";

vi.mock("../src/node/native-seek.js", () => ({ loadNativeSeekBinding: vi.fn() }));
const opened: FuseFileSystem[] = [];
afterEach(async () => { await Promise.all(opened.splice(0).map(fs => fs.destroy())); vi.restoreAllMocks(); });

function deferred<Value = void>() {
  let resolve!: (value: Value | PromiseLike<Value>) => void;
  const promise = new Promise<Value>(complete => { resolve = complete; });
  return { promise, resolve };
}

async function fixture(directory = true) {
  const binding = nativeRealBinding();
  const stat = nativeRealStat({ ino: 2n, mode: directory ? 0o040755 : 0o100644, size: directory ? 0n : 3n });
  binding.realLookup.mockResolvedValue({ errno: 0, fd: 11, stat });
  binding.realGetattr.mockImplementation(async fd => ({ errno: 0, stat: fd === 10 ? nativeRealStat() : stat }));
  binding.realOpen.mockResolvedValue({ errno: 0, fd: 22 });
  binding.realRead.mockResolvedValue({ errno: 21 });
  vi.mocked(loadNativeSeekBinding).mockResolvedValue(binding);
  const fs = await openRealFuseFileSystem("/machine");
  opened.push(fs);
  const entry = await fs.lookup(fs.root, new TextEncoder().encode(directory ? "directory" : "file"));
  return { fs, entry, binding, stat };
}

it("opens a native directory for retained metadata and propagates native EISDIR on read", async () => {
  const { fs, entry, binding } = await fixture();
  const fh = await fs.open(entry.ino);
  expect(binding.realOpen).toHaveBeenCalledExactlyOnceWith(11, 0);
  expect(await fs.getattr(entry.ino, fh)).toEqual(entry.attr);
  expect(binding.realGetattr).toHaveBeenCalledExactlyOnceWith(22);
  expect(await fs.fileInfo!(entry.ino, fh)).toMatchObject({ seekable: true });
  await expect(fs.read(entry.ino, fh, 0n, 1)).rejects.toMatchObject({ code: "EISDIR" });
  expect(binding.realRead).toHaveBeenCalledExactlyOnceWith(22, 0n, 1);
  await fs.release(entry.ino, fh);
  expect(binding.realClose).toHaveBeenCalledExactlyOnceWith(22);
});

it("releases directory descriptors and lookups when whole-file or stream reads fail", async () => {
  const { fs, entry, binding } = await fixture();
  await fs.forget(entry.ino, 1);
  binding.realClose.mockClear();
  await expect(readFuseFile(fs, "/directory")).rejects.toMatchObject({ code: "EISDIR" });
  const stream = readFuseFileStream(fs, "/directory");
  try { await expect(stream.next()).rejects.toMatchObject({ code: "EISDIR" }); }
  finally { await stream.return(undefined); }
  expect(binding.realClose.mock.calls.map(([fd]) => fd)).toEqual([22, 11, 22, 11]);
});

it("keeps regular-file positional reads available", async () => {
  const { fs, entry, binding } = await fixture(false);
  binding.realRead.mockResolvedValue({ errno: 0, bytes: new TextEncoder().encode("bc") });
  const fh = await fs.open(entry.ino);
  expect(await fs.read(entry.ino, fh, 1n, 2)).toEqual(new TextEncoder().encode("bc"));
  expect(binding.realRead).toHaveBeenCalledExactlyOnceWith(22, 1n, 2);
});

it("retains directory metadata after its name and lookup reference disappear", async () => {
  const { fs, entry, binding, stat } = await fixture();
  const fh = await fs.open(entry.ino);
  binding.realLookup.mockResolvedValue({ errno: 0, fd: 12, stat: nativeRealStat({ ino: 3n, mode: 0o100644 }) });
  const replacement = await fs.lookup(fs.root, new TextEncoder().encode("directory"));
  expect(replacement.ino).not.toBe(entry.ino);
  binding.realGetattr.mockResolvedValue({ errno: 0, stat: { ...stat, nlink: 0n } });
  await fs.forget(entry.ino, 1);
  expect(await fs.getattr(entry.ino, fh)).toMatchObject({ type: "directory", ino: 2n, nlink: 0n });
  expect(binding.realGetattr).toHaveBeenLastCalledWith(22);
  expect(binding.realClose).not.toHaveBeenCalledWith(11);
  await fs.release(entry.ino, fh);
  expect(binding.realClose.mock.calls.map(([fd]) => fd)).toEqual([22, 11]);
  await expect(fs.getattr(entry.ino)).rejects.toMatchObject({ code: "EBADF" });
});

it.each([[-1n, 1], [0n, -1], [0n, 1.5], [0x8000000000000000n, 1]] as const)(
  "rejects invalid read bounds before native dispatch: %s, %s", async (offset, size) => {
    const { fs, entry, binding } = await fixture();
    const fh = await fs.open(entry.ino);
    await expect(fs.read(entry.ino, fh, offset, size)).rejects.toMatchObject({ code: "EINVAL" });
    expect(binding.realRead).not.toHaveBeenCalled();
  },
);

it("bounds a large directory read before native dispatch", async () => {
  const { fs, entry, binding } = await fixture();
  const fh = await fs.open(entry.ino);
  await expect(fs.read(entry.ino, fh, 0n, Number.MAX_SAFE_INTEGER)).rejects.toMatchObject({ code: "EISDIR" });
  expect(binding.realRead).toHaveBeenCalledExactlyOnceWith(22, 0n, 65536);
});

it("enrolls metadata before a reentrant release and closes only once", async () => {
  const { fs, entry, binding, stat } = await fixture();
  const fh = await fs.open(entry.ino), entered = deferred(), result = deferred<NativeRealResult>();
  let closing: Promise<void> | undefined;
  binding.realGetattr.mockImplementation(() => { closing = fs.release(entry.ino, fh); entered.resolve(); return result.promise; });
  const stating = fs.getattr(entry.ino, fh);
  await entered.promise;
  try {
    expect(binding.realClose).not.toHaveBeenCalled();
    await expect(fs.getattr(entry.ino, fh)).rejects.toMatchObject({ code: "EBADF" });
    await expect(fs.read(entry.ino, fh, 0n, 1)).rejects.toMatchObject({ code: "EBADF" });
  } finally {
    result.resolve({ errno: 0, stat });
    await closing;
  }
  expect(await stating).toEqual(entry.attr);
  await fs.release(entry.ino, fh);
  expect(binding.realClose).toHaveBeenCalledExactlyOnceWith(22);
});

it.each([false, null, 0, "", NaN])("preserves cancellation during retained metadata and drains before close: %s", async reason => {
  const { fs, entry, binding, stat } = await fixture();
  await expect(fs.open(entry.ino, { signal: AbortSignal.abort(reason) })).rejects.toBe(reason);
  expect(binding.realOpen).not.toHaveBeenCalled();
  const fh = await fs.open(entry.ino), entered = deferred(), native = deferred<NativeRealResult>();
  const controller = new AbortController();
  binding.realGetattr.mockImplementation(() => { entered.resolve(); return native.promise; });
  const result = fs.getattr(entry.ino, fh, { signal: controller.signal }).then(value => ({ value }), error => ({ error }));
  await entered.promise;
  controller.abort(reason);
  const closing = fs.release(entry.ino, fh);
  try { expect(binding.realClose).not.toHaveBeenCalled(); }
  finally { native.resolve({ errno: 0, stat }); await closing; }
  expect(await result).toEqual({ error: reason });
  expect(binding.realClose).toHaveBeenCalledExactlyOnceWith(22);
});

it.each([false, null, 0, "", NaN])("closes a directory acquired after open cancellation: %s", async reason => {
  const { fs, entry, binding } = await fixture();
  const entered = deferred(), native = deferred<NativeRealResult>(), controller = new AbortController();
  binding.realOpen.mockImplementation(() => { entered.resolve(); return native.promise; });
  let settled = false;
  const result = fs.open(entry.ino, { signal: controller.signal })
    .then(value => { settled = true; return { value }; }, error => { settled = true; return { error }; });
  await entered.promise;
  controller.abort(reason);
  try {
    await Promise.resolve();
    expect(settled).toBe(false);
    expect(binding.realClose).not.toHaveBeenCalled();
  } finally { native.resolve({ errno: 0, fd: 22 }); await result; }
  expect(await result).toEqual({ error: reason });
  expect(binding.realClose).toHaveBeenCalledExactlyOnceWith(22);
});

it.each([false, null, 0, "", NaN, undefined])("keeps metadata and close failures separate: %s", async reason => {
  const { fs, entry, binding } = await fixture();
  const fh = await fs.open(entry.ino);
  binding.realGetattr.mockRejectedValue(reason);
  binding.realClose.mockImplementation(async fd => { if (fd === 22) throw reason; return { errno: 0 }; });
  await expect(fs.getattr(entry.ino, fh)).rejects.toBe(reason);
  await expect(fs.release(entry.ino, fh)).rejects.toBe(reason);
  await expect(fs.release(entry.ino, fh)).rejects.toBe(reason);
  expect(binding.realClose).toHaveBeenCalledExactlyOnceWith(22);
});
