import { setImmediate } from "node:timers/promises";
import { expect, it, vi } from "vitest";
import { FsError } from "../src/contracts/errors.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { writeFuseFile } from "../src/fs/fuse-runtime.js";
import { PythonFileSystem } from "../src/python/index.js";

const operations = [
  { op: "ftruncate", method: "setattr", args: [0] },
  { op: "sync", method: "fsync", args: [false] },
  { op: "fstat", method: "getattr", args: [] },
  { op: "fileInfo", method: "fileInfo", args: [] },
  { op: "read", method: "read", args: [1, 0] },
  { op: "write", method: "write", args: [Uint8Array.of(1), 0] },
] as const;

it.each(operations)("descriptor close drains admitted $op and closes admission immediately", async ({ op, method, args }) => {
  const fs = createMemoryFuseFileSystem();
  const service = new PythonFileSystem(fs, { cwd: "/" });
  const fd = await service.dispatch({ op: "open", args: ["/file", 66] });
  const other = await service.dispatch({ op: "open", args: ["/other", 66] });
  const entered = Promise.withResolvers<void>();
  const gate = Promise.withResolvers<void>();
  const original = fs[method]!;
  vi.spyOn(fs, method).mockImplementationOnce(async (...parameters: Parameters<typeof original>) => {
    entered.resolve();
    await gate.promise;
    return Reflect.apply(original, fs, parameters);
  });
  const release = vi.spyOn(fs, "release");
  const flush = vi.spyOn(fs, "flush");
  const pending = service.dispatch({ op, args: [fd, ...args] });
  const result = Promise.allSettled([pending]);
  await entered.promise;
  let closed = false;
  const closing = service.dispatch({ op: "close", args: [fd] }).then(() => { closed = true; });
  try {
    for (const request of [...operations, { op: "position", args: [] }, { op: "close", args: [] }]) {
      await expect(service.dispatch({ op: request.op, args: [fd, ...request.args] })).rejects.toMatchObject({ code: "EBADF" });
    }
    await expect(service.dispatch({ op: "write", args: [other, Uint8Array.of(2), 0] })).resolves.toBe(1);
    await setImmediate();
    expect(closed).toBe(false);
    expect(flush).not.toHaveBeenCalled();
    expect(release).not.toHaveBeenCalled();
    gate.resolve();
    expect(await result).toMatchObject([{ status: "fulfilled" }]);
    await closing;
    expect(flush).toHaveBeenCalledTimes(1);
    expect(release).toHaveBeenCalledTimes(1);
    expect(flush.mock.invocationCallOrder[0]).toBeLessThan(release.mock.invocationCallOrder[0]!);
  } finally {
    gate.resolve();
    await Promise.allSettled([pending, closing]);
    await service.close();
    await fs.destroy();
  }
  expect(release).toHaveBeenCalledTimes(2);
});

it("queues metadata, position, truncation and sync with file I/O before close", async () => {
  const fs = createMemoryFuseFileSystem();
  const service = new PythonFileSystem(fs, { cwd: "/" });
  const fd = await service.dispatch({ op: "open", args: ["/file", 66] });
  const entered = Promise.withResolvers<void>();
  const gate = Promise.withResolvers<void>();
  const write = fs.write!;
  vi.spyOn(fs, "write").mockImplementationOnce(async (...args) => {
    entered.resolve();
    await gate.promise;
    return write(...args);
  });
  const writing = service.dispatch({ op: "write", args: [fd, Uint8Array.of(1, 2, 3), null] });
  await entered.promise;
  const position = service.dispatch({ op: "position", args: [fd] });
  const truncating = service.dispatch({ op: "ftruncate", args: [fd, 2] });
  const stat = service.dispatch({ op: "fstat", args: [fd] });
  const info = service.dispatch({ op: "fileInfo", args: [fd] });
  const syncing = service.dispatch({ op: "sync", args: [fd, true] });
  const reading = service.dispatch({ op: "read", args: [fd, 3, 0] });
  const closing = service.dispatch({ op: "close", args: [fd] });
  const results = Promise.allSettled([writing, position, truncating, stat, info, syncing, reading, closing]);
  gate.resolve();
  try {
    expect(await results).toMatchObject([
      { status: "fulfilled", value: 3 },
      { status: "fulfilled", value: 3 },
      { status: "fulfilled", value: undefined },
      { status: "fulfilled", value: { attr: { size: 2n } } },
      { status: "fulfilled" },
      { status: "fulfilled", value: undefined },
      { status: "fulfilled", value: Uint8Array.of(1, 2) },
      { status: "fulfilled", value: undefined },
    ]);
  } finally { await service.close(); await fs.destroy(); }
});

it.each(["failure", "cancellation", "shutdown", "service shutdown"] as const)("drains failed metadata during %s and releases exactly once", async outcome => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/file", Uint8Array.of(1));
  const controller = new AbortController();
  const service = new PythonFileSystem(fs, { cwd: "/", signal: controller.signal });
  const fd = await service.dispatch({ op: "open", args: ["/file", 2] });
  const entered = Promise.withResolvers<void>();
  const gate = Promise.withResolvers<void>();
  const failure = new FsError("EIO");
  let reason: unknown = failure;
  vi.spyOn(fs, "getattr").mockImplementationOnce(async (_ino, _fh, options) => {
    entered.resolve();
    await gate.promise;
    if (outcome.endsWith("shutdown")) reason = options!.signal!.reason;
    options!.signal!.throwIfAborted();
    throw failure;
  });
  const release = vi.spyOn(fs, "release");
  const flush = vi.spyOn(fs, "flush");
  const pending = service.dispatch({ op: "fstat", args: [fd] });
  const result = Promise.allSettled([pending]);
  await entered.promise;
  let closed = false;
  const closing = (outcome === "service shutdown" ? service.close() : service.dispatch({ op: "close", args: [fd] })).then(() => { closed = true; });
  const shutdown = outcome.endsWith("shutdown") ? service.close() : undefined;
  if (outcome === "cancellation") { reason = false; controller.abort(reason); }
  try {
    await setImmediate();
    expect(closed).toBe(false);
    expect(release).not.toHaveBeenCalled();
    gate.resolve();
    const [settled] = await result;
    expect(settled).toEqual({ status: "rejected", reason });
    if (settled?.status === "rejected") expect(settled.reason).toBe(reason);
    if (outcome.endsWith("shutdown")) expect(reason).toMatchObject({ code: "ECANCELED" });
    await closing;
    await shutdown;
    expect(flush).toHaveBeenCalledTimes(outcome === "failure" ? 1 : 0);
    expect(release).toHaveBeenCalledTimes(1);
    expect(release.mock.calls[0]![2]).toEqual(outcome === "cancellation" || outcome === "shutdown" ? { discard: true } : undefined);
  } finally {
    gate.resolve();
    await Promise.allSettled([pending, closing, shutdown]);
    await service.close();
    await fs.destroy();
  }
  expect(release).toHaveBeenCalledTimes(1);
});

it('closes read-only handles without requiring a writable flush capability', async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, '/source.py', new TextEncoder().encode('answer = 42'));
  const service = new PythonFileSystem(fs, { cwd: '/' });
  const flush = vi.spyOn(fs, 'flush').mockRejectedValue(new FsError('ENOTSUP'));
  const release = vi.spyOn(fs, 'release');
  try {
    const fd = await service.dispatch({ op: 'open', args: ['/source.py', 0] });
    await expect(service.dispatch({ op: 'read', args: [fd, 11, 0] })).resolves.toEqual(new TextEncoder().encode('answer = 42'));
    await expect(service.dispatch({ op: 'close', args: [fd] })).resolves.toBeUndefined();
    expect(flush).not.toHaveBeenCalled();
    expect(release).toHaveBeenCalledTimes(1);
  } finally { await service.close(); await fs.destroy(); }
});
