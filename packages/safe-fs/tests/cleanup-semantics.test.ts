import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { FsError, readBytes } from "../src/index.js";
import type { ByteSource } from "../src/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createMountFuseFileSystem } from "../src/fs/mount/index.js";
import { createOverlayFuseFileSystem } from "../src/fs/overlay/index.js";
import { openRealFuseFileSystem } from "../src/fs/real/index.js";
import { readFuseFileStream, writeFuseFile } from "../src/fs/fuse-runtime.js";
import { loadNativeSeekBinding } from "../src/node/native-seek.js";
import { nativeRealBinding, nativeRealStat } from "./helpers/native-real-binding.js";
vi.mock("../src/node/native-seek.js", () => ({ loadNativeSeekBinding: vi.fn() }));
let binding: ReturnType<typeof nativeRealBinding>;
beforeEach(() => {
  binding = nativeRealBinding();
  const stat = nativeRealStat({ ino: 2n, mode: 0o100644, size: 5n });
  binding.realLookup.mockResolvedValue({ errno: 0, fd: 11, stat });
  binding.realGetattr.mockImplementation(async fd => ({ errno: 0, stat: fd === 10 ? nativeRealStat() : stat }));
  binding.realOpen.mockResolvedValue({ errno: 0, fd: 30 });
  binding.realRead.mockImplementation(async (_fd, offset, maximum) => ({ errno: 0, bytes: new TextEncoder().encode("bytes").slice(Number(offset), Number(offset) + maximum) }));
  vi.mocked(loadNativeSeekBinding).mockResolvedValue(binding);
});
afterEach(() => { vi.restoreAllMocks(); });
async function real() {
  const fs = await openRealFuseFileSystem("/machine");
  onTestFinished(() => fs.destroy());
  return fs;
}
function closes() { return binding.realClose.mock.calls.filter(([fd]) => fd === 30).length; }
function failClose() { binding.realClose.mockImplementation(async fd => ({ errno: fd === 30 ? 28 : 0 })); }

function sourceWithCleanup(cleanup: () => Promise<IteratorResult<Uint8Array>>) {
  const cleanupCall = vi.fn(cleanup);
  const iterator: AsyncIterator<Uint8Array> = {
    next: async () => ({ done: false, value: new Uint8Array([1]) }),
    return: cleanupCall
  };
  const source: ByteSource = { [Symbol.asyncIterator]: () => iterator };
  return { source, iterator, cleanupCall };
}

describe("byte iterator cleanup precedence", () => {
  it("preserves a successful early-return value and returns the source once", async () => {
    const { source, cleanupCall } = sourceWithCleanup(async () => ({ done: true, value: undefined }));
    const iterator = readBytes(source);
    await iterator.next();
    await expect(iterator.return("finished")).resolves.toEqual({ done: true, value: "finished" });
    expect(cleanupCall).toHaveBeenCalledOnce();
  });

  it("surfaces cleanup rejection on normal early return", async () => {
    const failure = new Error("cleanup");
    const { source, cleanupCall } = sourceWithCleanup(async () => { throw failure; });
    const iterator = readBytes(source);
    await iterator.next();
    await expect(iterator.return(undefined)).rejects.toBe(failure);
    expect(cleanupCall).toHaveBeenCalledOnce();
  });

  it.each([new Error("primary"), undefined, null])("retains a source failure over cleanup failure: %s", async (primary) => {
    const { source, iterator, cleanupCall } = sourceWithCleanup(async () => { throw new Error("cleanup"); });
    iterator.next = async () => { throw primary; };
    await expect(readBytes(source).next()).rejects.toBe(primary);
    expect(cleanupCall).toHaveBeenCalledOnce();
  });

  it("retains an injected throw over a cleanup failure", async () => {
    const primary = new Error("consumer throw");
    const { source, cleanupCall } = sourceWithCleanup(async () => { throw new Error("cleanup"); });
    const iterator = readBytes(source);
    await iterator.next();
    await expect(iterator.throw(primary)).rejects.toBe(primary);
    expect(cleanupCall).toHaveBeenCalledOnce();
  });

  it("retains cancellation identity without waiting for pending cleanup", async () => {
    const controller = new AbortController();
    const reason = { cancelled: true };
    let rejectCleanup!: (error: unknown) => void;
    const cleanup = new Promise<IteratorResult<Uint8Array>>((_resolve, reject) => { rejectCleanup = reject; });
    const { source, iterator, cleanupCall } = sourceWithCleanup(() => cleanup);
    iterator.next = async () => { controller.abort(reason); throw new Error("read failed"); };
    await expect(readBytes(source, controller.signal).next()).rejects.toBe(reason);
    expect(cleanupCall).toHaveBeenCalledOnce();
    rejectCleanup(new Error("late cleanup"));
    await Promise.resolve();
  });
});

describe("native real read-stream cleanup", () => {
  it("preserves normal iterator return and closes exactly once", async () => {
    const iterator = readFuseFileStream(await real(), "/file")[Symbol.asyncIterator]();
    await iterator.next();
    await expect(iterator.return!("finished")).resolves.toEqual({ done: true, value: "finished" });
    expect(closes()).toBe(1);
  });

  it.each(["exhaustion", "return"] as const)("reports a close failure after successful %s", async (ending) => {
    failClose();
    const iterator = readFuseFileStream(await real(), "/file")[Symbol.asyncIterator]();
    await iterator.next();
    const completed = ending === "return" ? iterator.return!(undefined) : iterator.next();
    await expect(completed).rejects.toMatchObject({ code: "ENOSPC" });
    expect(closes()).toBe(1);
  });

  it("does not mask a read failure with a close failure", async () => {
    binding.realRead.mockResolvedValue({ errno: 13 });
    failClose();
    const iterator = readFuseFileStream(await real(), "/file")[Symbol.asyncIterator]();
    await expect(iterator.next()).rejects.toMatchObject({ code: "EACCES" });
    expect(closes()).toBe(1);
  });

  it("does not mask cancellation reason with a close failure", async () => {
    const controller = new AbortController();
    const reason = { cancelled: true };
    binding.realRead.mockImplementation(async () => { controller.abort(reason); return { errno: 0, bytes: Uint8Array.of(1) }; });
    failClose();
    const iterator = readFuseFileStream(await real(), "/file", { signal: controller.signal })[Symbol.asyncIterator]();
    await expect(iterator.next()).rejects.toBe(reason);
    expect(closes()).toBe(1);
  });

  it("retains an injected consumer error over a close failure", async () => {
    failClose();
    const iterator = readFuseFileStream(await real(), "/file")[Symbol.asyncIterator]();
    await iterator.next();
    await expect(iterator.throw!(new FsError("EACCES"))).rejects.toMatchObject({ code: "EACCES" });
    expect(closes()).toBe(1);
  });
});

describe.each(["success", "failure"] as const)("wrapper cleanup after writer %s", outcome => {
  it("preserves mount copy failure precedence and always closes the source", async () => {
    const reader = createMemoryFuseFileSystem(), writer = createMemoryFuseFileSystem(), root = createMemoryFuseFileSystem();
    const primary = new FsError("EACCES"), cleanup = new FsError("ENOSPC");
    await writeFuseFile(reader, "/file", Uint8Array.of(1));
    const release = reader.release, close = vi.fn(async (...args: Parameters<typeof release>) => { await release(...args); throw cleanup; });
    reader.release = close;
    if (outcome === "failure") writer.write = async () => { throw primary; };
    const fs = createMountFuseFileSystem([{ path: "/", core: root, readOnly: false },
      { path: "/from", core: reader, readOnly: false }, { path: "/to", core: writer, readOnly: false }]);
    try {
      await expect(writeFuseFile(fs, "/to/file", readFuseFileStream(fs, "/from/file"))).rejects.toBe(outcome === "failure" ? primary : cleanup);
      expect(close).toHaveBeenCalledOnce();
    } finally { await fs.destroy(); await reader.destroy(); await writer.destroy(); await root.destroy(); }
  });

  it("preserves overlay write failure precedence and always closes the source", async () => {
    const upper = createMemoryFuseFileSystem(), lower = createMemoryFuseFileSystem();
    const primary = new FsError("EACCES"), cleanup = new FsError("ENOSPC");
    const cleanupCall = vi.fn(async () => { throw cleanup; });
    const source = (async function* () {
      try { yield Uint8Array.of(1); }
      finally { await cleanupCall(); }
    })();
    if (outcome === "failure") upper.write = async () => { throw primary; };
    const fs = createOverlayFuseFileSystem({ upper, lower });
    try {
      await expect(writeFuseFile(fs, "/file", source)).rejects.toBe(outcome === "failure" ? primary : cleanup);
      expect(cleanupCall).toHaveBeenCalledOnce();
    } finally { await fs.destroy(); await upper.destroy(); await lower.destroy(); }
  });
});
