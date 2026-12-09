import { afterEach, describe, expect, it, vi } from "vitest";
import { openRealFuseFileSystem } from "../src/fs/real/fuse.js";
import { loadNativeSeekBinding } from "../src/node/native-seek.js";
import { nativeRealBinding, nativeRealStat } from "./helpers/native-real-binding.js";
import type { FuseFileSystem } from "../src/contracts/fuse.js";
import type { NativeRealBinding, NativeSeekBinding } from "../src/native/loader.js";

type NativeSeekResult = Awaited<ReturnType<NativeSeekBinding["seekEnd"]>>;

vi.mock("../src/node/native-seek.js", () => ({ loadNativeSeekBinding: vi.fn() }));
const opened: FuseFileSystem[] = [];
afterEach(async () => { await Promise.all(opened.splice(0).map(fs => fs.destroy())); vi.restoreAllMocks(); });

function deferred<Value = void>() {
  let resolve!: (value: Value | PromiseLike<Value>) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<Value>((accept, fail) => { resolve = accept; reject = fail; });
  return { promise, resolve, reject };
}

async function fixture(access: "read" | "write" = "read", directory = false) {
  const binding = {
    ...nativeRealBinding(),
    realAppend: vi.fn<NativeRealBinding["realAppend"]>(async () => ({ errno: 0, count: 1, position: 4n })),
  };
  const stat = nativeRealStat({ ino: 2n, mode: directory ? 0o040755 : 0o100600, size: directory ? 0n : 3n });
  binding.realLookup.mockResolvedValue({ errno: 0, fd: 11, stat });
  binding.realGetattr.mockResolvedValue({ errno: 0, stat });
  binding.realOpen.mockResolvedValue({ errno: 0, fd: 22 });
  binding.realRead.mockResolvedValue({ errno: 0, bytes: new TextEncoder().encode("abc") });
  binding.seekEnd.mockResolvedValue({ errno: 0, offset: 9007199254740993n });
  vi.mocked(loadNativeSeekBinding).mockResolvedValue(binding);
  const fs = await openRealFuseFileSystem("/machine");
  opened.push(fs);
  const { ino } = await fs.lookup(fs.root, new TextEncoder().encode(directory ? "directory" : "file"));
  const fh = await fs.open(ino, { access });
  return { fs, ino, fh, binding };
}

for (const [profile, access, directory] of [
  ["file reader", "read", false], ["directory reader", "read", true], ["writable file", "write", false],
] as const) describe(`native FUSE seek: ${profile}`, () => {
  it.each([0n, 9007199254740993n, 0x7fffffffffffffffn])("preserves exact native offset %s without using stat size", async offset => {
    const { fs, ino, fh, binding } = await fixture(access, directory);
    binding.seekEnd.mockImplementation(async function (this: unknown, fd) {
      expect(this).toBe(binding);
      expect(fd).toBe(22);
      return { errno: 0, offset };
    });
    expect(await fs.seekEnd!(ino, fh)).toBe(offset);
    expect(binding.seekEnd).toHaveBeenCalledExactlyOnceWith(22);
    expect(binding.realGetattr).not.toHaveBeenCalled();
    expect(binding.realOpen).toHaveBeenCalledExactlyOnceWith(11, access === "read" ? 0 : 1);
  });

  it("keeps the acquired descriptor after the name resolves to a different inode", async () => {
    const { fs, ino, fh, binding } = await fixture(access, directory);
    binding.realLookup.mockResolvedValue({ errno: 0, fd: 12, stat: nativeRealStat({ ino: 3n, mode: 0o100600 }) });
    const replacement = await fs.lookup(fs.root, new TextEncoder().encode(directory ? "directory" : "file"));
    expect(replacement.ino).not.toBe(ino);
    await fs.forget(ino, 1);
    expect(await fs.seekEnd!(ino, fh)).toBe(9007199254740993n);
    expect(binding.seekEnd).toHaveBeenCalledExactlyOnceWith(22);
    expect(binding.realClose).not.toHaveBeenCalledWith(11);
    await fs.release(ino, fh);
    expect(binding.realClose.mock.calls.map(([fd]) => fd)).toEqual([22, 11]);
    await expect(fs.seekEnd!(ino, fh)).rejects.toMatchObject({ code: "EBADF" });
    expect(binding.realOpen).toHaveBeenCalledOnce();
  });

  it.each([false, null, 0, "", NaN])("rejects cancellation before native dispatch: %s", async reason => {
    const { fs, ino, fh, binding } = await fixture(access, directory);
    await expect(fs.seekEnd!(ino, fh, { signal: AbortSignal.abort(reason) })).rejects.toBe(reason);
    expect(binding.seekEnd).not.toHaveBeenCalled();
  });

  it.each([false, null, 0, "", NaN])("drains native work before release after cancellation: %s", async reason => {
    const { fs, ino, fh, binding } = await fixture(access, directory);
    const entered = deferred(), native = deferred<NativeSeekResult>(), controller = new AbortController();
    binding.seekEnd.mockImplementation(() => { entered.resolve(); return native.promise; });
    const result = fs.seekEnd!(ino, fh, { signal: controller.signal }).then(value => ({ value }), error => ({ error }));
    await entered.promise;
    controller.abort(reason);
    const closing = fs.release(ino, fh);
    try {
      await Promise.resolve();
      expect(binding.realClose).not.toHaveBeenCalled();
      await expect(fs.seekEnd!(ino, fh)).rejects.toMatchObject({ code: "EBADF" });
    } finally {
      native.resolve({ errno: 0, offset: 7n });
      await closing;
    }
    expect(await result).toEqual({ error: reason });
    expect(binding.realClose).toHaveBeenCalledExactlyOnceWith(22);
  });

  it("enrolls before a reentrant release and drains an admitted seek", async () => {
    const { fs, ino, fh, binding } = await fixture(access, directory);
    const entered = deferred(), native = deferred<NativeSeekResult>();
    let closing: Promise<void> | undefined;
    binding.seekEnd.mockImplementation(() => { closing = fs.release(ino, fh); entered.resolve(); return native.promise; });
    const seeking = fs.seekEnd!(ino, fh);
    await entered.promise;
    try {
      expect(binding.realClose).not.toHaveBeenCalled();
      await expect(fs.getattr(ino, fh)).rejects.toMatchObject({ code: "EBADF" });
    } finally {
      native.resolve({ errno: 0, offset: 7n });
      await closing;
    }
    expect(await seeking).toBe(7n);
    expect(binding.realClose).toHaveBeenCalledExactlyOnceWith(22);
  });

  it.each([false, null, 0, "", NaN, undefined])("keeps native failure separate from close failure: %s", async reason => {
    const { fs, ino, fh, binding } = await fixture(access, directory);
    const entered = deferred(), native = deferred<NativeSeekResult>();
    binding.seekEnd.mockImplementation(() => { entered.resolve(); return native.promise; });
    binding.realClose.mockImplementation(async fd => { if (fd === 22) throw false; return { errno: 0 }; });
    const result = fs.seekEnd!(ino, fh).then(value => ({ value }), error => ({ error }));
    await entered.promise;
    const closing = fs.release(ino, fh).then(() => ({ closed: true }), error => ({ error }));
    expect(binding.realClose).not.toHaveBeenCalled();
    native.reject(reason);
    expect(await result).toEqual({ error: reason });
    expect(await closing).toEqual({ error: false });
    expect(binding.realClose).toHaveBeenCalledExactlyOnceWith(22);
  });

  it("keeps cancellation primary over a late native failure", async () => {
    const { fs, ino, fh, binding } = await fixture(access, directory);
    const entered = deferred(), native = deferred<NativeSeekResult>(), controller = new AbortController();
    binding.seekEnd.mockImplementation(() => { entered.resolve(); return native.promise; });
    const result = fs.seekEnd!(ino, fh, { signal: controller.signal }).then(value => ({ value }), error => ({ error }));
    await entered.promise;
    controller.abort(null);
    const closing = fs.release(ino, fh);
    native.reject(false);
    expect(await result).toEqual({ error: null });
    await closing;
  });

  it.each([[9, "EBADF"], [22, "EINVAL"], [29, "ESPIPE"]] as const)("maps native errno %s to %s", async (errno, code) => {
    const { fs, ino, fh, binding } = await fixture(access, directory);
    binding.seekEnd.mockResolvedValue({ errno, offset: -1n });
    await expect(fs.seekEnd!(ino, fh)).rejects.toMatchObject({ code });
  });

  it.each([-1n, 0x8000000000000000n, 1, undefined, null])("rejects invalid native offsets: %s", async offset => {
    const { fs, ino, fh, binding } = await fixture(access, directory);
    binding.seekEnd.mockResolvedValue({ errno: 0, offset } as NativeSeekResult);
    await expect(fs.seekEnd!(ino, fh)).rejects.toMatchObject({ code: "EIO" });
  });

  it("refuses a handle for another inode or a released handle before native dispatch", async () => {
    const { fs, ino, fh, binding } = await fixture(access, directory);
    await expect(fs.seekEnd!(fs.root, fh)).rejects.toMatchObject({ code: "EBADF" });
    await fs.release(ino, fh);
    await expect(fs.seekEnd!(ino, fh)).rejects.toMatchObject({ code: "EBADF" });
    await fs.release(ino, fh);
    expect(binding.seekEnd).not.toHaveBeenCalled();
    expect(binding.realClose).toHaveBeenCalledExactlyOnceWith(22);
  });
});

it("preserves positioned reads across native seek", async () => {
  const { fs, ino, fh, binding } = await fixture();
  const before = await fs.read(ino, fh, 0n, 3);
  await fs.seekEnd!(ino, fh);
  expect(await fs.read(ino, fh, 0n, 3)).toEqual(before);
  expect(binding.realRead.mock.calls).toEqual([[22, 0n, 3], [22, 0n, 3]]);
});

it("does not infer native seek support from file metadata", async () => {
  const { fs, ino, fh, binding } = await fixture();
  Reflect.deleteProperty(binding, "seekEnd");
  await expect(fs.seekEnd!(ino, fh)).rejects.toMatchObject({ code: "ENOTSUP" });
  expect(binding.realGetattr).not.toHaveBeenCalled();
});

it("serializes append and seek on one handle while canceling queued work", async () => {
  const { fs, ino, fh, binding } = await fixture("write");
  const entered = deferred(), append = deferred<Awaited<ReturnType<NativeRealBinding["realAppend"]>>>();
  binding.realAppend.mockImplementation(() => { entered.resolve(); return append.promise; });
  const writing = fs.append!(ino, fh, Uint8Array.of(97));
  await entered.promise;
  const controller = new AbortController();
  const canceled = fs.seekEnd!(ino, fh, { signal: controller.signal }).then(value => ({ value }), error => ({ error }));
  const seeking = fs.seekEnd!(ino, fh);
  controller.abort(false);
  const closing = fs.release(ino, fh);
  try {
    await Promise.resolve();
    expect(binding.seekEnd).not.toHaveBeenCalled();
    expect(binding.realClose).not.toHaveBeenCalled();
  } finally {
    append.resolve({ errno: 0, count: 1, position: 4n });
    await closing;
  }
  expect(await writing).toEqual({ count: 1, position: 4n });
  expect(await canceled).toEqual({ error: false });
  expect(await seeking).toBe(9007199254740993n);
  expect(binding.seekEnd).toHaveBeenCalledExactlyOnceWith(22);
});

it("allows independent handles to seek concurrently", async () => {
  const { fs, ino, fh, binding } = await fixture();
  binding.realOpen.mockResolvedValue({ errno: 0, fd: 23 });
  const other = await fs.open(ino);
  const entered = deferred(), native = deferred<NativeSeekResult>();
  binding.seekEnd.mockImplementation(fd => {
    if (fd === 22) { entered.resolve(); return native.promise; }
    return Promise.resolve({ errno: 0, offset: 5n });
  });
  const first = fs.seekEnd!(ino, fh);
  await entered.promise;
  try { expect(await fs.seekEnd!(ino, other)).toBe(5n); }
  finally { native.resolve({ errno: 0, offset: 7n }); await first; }
  expect(await first).toBe(7n);
});

it("drains a native seek before filesystem destruction closes descriptors", async () => {
  const { fs, ino, fh, binding } = await fixture();
  const entered = deferred(), native = deferred<NativeSeekResult>();
  binding.seekEnd.mockImplementation(() => { entered.resolve(); return native.promise; });
  const seeking = fs.seekEnd!(ino, fh);
  await entered.promise;
  const destroying = fs.destroy();
  try {
    await Promise.resolve();
    expect(binding.realClose).not.toHaveBeenCalled();
    await expect(fs.seekEnd!(ino, fh)).rejects.toMatchObject({ code: "EBADF" });
  } finally {
    native.resolve({ errno: 0, offset: 7n });
    await destroying;
  }
  expect(await seeking).toBe(7n);
  expect(binding.realClose.mock.calls.map(([fd]) => fd).sort()).toEqual([10, 11, 22]);
});

it.each([false, null, 0, "", NaN, undefined])("preserves binding initialization failure before acquiring the root: %s", async reason => {
  vi.mocked(loadNativeSeekBinding).mockRejectedValue(reason);
  await expect(openRealFuseFileSystem("/machine")).rejects.toBe(reason);
});
