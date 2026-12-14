import { expect, it, vi } from "vitest";
import { FsError } from "./contracts/errors.js";
import { createMemoryFuseFileSystem } from "./fs/memory/index.js";
import { PagedStorage, PagedStorageCache } from "./storage.js";

it.each(["before", "queued", "create", "write", "after"] as const)("isolates owner close %s eviction across repeated cache reuse", async phase => {
  const fs = createMemoryFuseFileSystem(), cache = new PagedStorageCache(1);
  let live = 0;
  const memoryBudget = { reserve(bytes: number) {
    live += bytes;
    expect(live).toBeLessThanOrEqual(3 * cache.pageBytes);
    return () => { live -= bytes; };
  } };
  const context = { fs, cwd: "/", env: {}, signal: new AbortController().signal, memoryBudget };
  const create = fs.createAnonymous!, write = fs.write!;
  const open = vi.spyOn(fs, "createAnonymous"), close = vi.spyOn(fs, "release");
  try {
    for (let round = 0; round < 3; round++) {
      const owner = new PagedStorage(context, 1, cache), requester = new PagedStorage(context, 1, cache);
      const entered = Promise.withResolvers<void>(), gate = Promise.withResolvers<void>();
      if (phase === "create") open.mockImplementationOnce(async (...args) => {
        const descriptor = await create(...args);
        entered.resolve(); await gate.promise;
        return descriptor;
      });
      if (phase === "write") vi.spyOn(fs, "write").mockImplementationOnce(async (...args) => {
        entered.resolve(); await gate.promise;
        return write(...args);
      });
      try {
        await owner.append(new Uint8Array(128).fill(37 + round));
        if (phase === "before") await owner.close();
        // Hold cache retirement so eviction encounters an already-closing owner.
        const held = phase === "queued" ? cache.run(() => gate.promise) : undefined;
        const bytes = new Uint8Array(128).fill(42 + round);
        const pending = requester.append(bytes).then(position => ({ position }), error => ({ error }));
        if (phase === "create" || phase === "write") await entered.promise;
        if (phase === "after") expect(await pending).toEqual({ position: 8 });
        const closing = owner.close();
        expect(owner.close()).toBe(closing);
        if (phase === "create" || phase === "write") expect(close).toHaveBeenCalledTimes(round * 2);
        gate.resolve(); await held;
        expect(await pending).toEqual({ position: 8 });
        await closing;
        expect(context.signal.aborted).toBe(false);
        expect(live).toBe(cache.pageBytes);
        expect(cache.residentBytes).toBe(cache.pageBytes);
        bytes.fill(255);
        const read = await requester.read(8, 128);
        expect(read).toEqual(new Uint8Array(128).fill(42 + round));
        read.fill(255);
        expect(await requester.read(8, 128)).toEqual(new Uint8Array(128).fill(42 + round));
        const unwritten = requester.allocate(128);
        expect(await requester.read(unwritten, 128)).toEqual(new Uint8Array(128));
        const next = await requester.append(new Uint8Array(cache.pageBytes).fill(91));
        expect(await requester.read(next, 128)).toEqual(new Uint8Array(128).fill(91));
        expect(await requester.read(8, 128)).toEqual(new Uint8Array(128).fill(42 + round));
        expect(cache.residentBytes).toBe(cache.pageBytes);
      } finally {
        gate.resolve();
        await Promise.all([owner.close(), requester.close()]);
      }
      expect(live).toBe(0);
      expect(cache.residentBytes).toBe(0);
      expect(close).toHaveBeenCalledTimes(open.mock.results.length);
    }
  } finally { await fs.destroy(); }
});

it.each(["fault", "fault-and-close", "owner-cancel", "requester-cancel", "shared-cancel"] as const)("preserves exact rejection during shared eviction: %s", async scenario => {
  const fs = createMemoryFuseFileSystem(), cache = new PagedStorageCache(1);
  const ownerSignal = new AbortController(), requesterSignal = scenario === "shared-cancel" ? ownerSignal : new AbortController();
  let live = 0;
  const memoryBudget = { reserve(bytes: number) { live += bytes; return () => { live -= bytes; }; } };
  const context = { fs, cwd: "/", env: {}, signal: ownerSignal.signal, memoryBudget };
  const owner = new PagedStorage(context, 1, cache);
  const requester = new PagedStorage({ ...context, signal: requesterSignal.signal }, 1, cache);
  const entered = Promise.withResolvers<void>(), gate = Promise.withResolvers<void>();
  // Even an unrelated ECANCELED fault must not be mistaken for close's reason.
  const reason = new FsError(scenario === "fault" ? "EIO" : "ECANCELED", { message: scenario });
  const write = fs.write!;
  vi.spyOn(fs, "write").mockImplementationOnce(async (...args) => {
    entered.resolve(); await gate.promise;
    if (scenario === "fault" || scenario === "fault-and-close") throw reason;
    return write(...args);
  });
  const open = vi.spyOn(fs, "createAnonymous"), close = vi.spyOn(fs, "release");
  try {
    await owner.append(Uint8Array.of(37));
    const pending = requester.append(Uint8Array.of(42)).then(() => undefined, error => error);
    await entered.promise;
    if (scenario === "owner-cancel" || scenario === "shared-cancel") ownerSignal.abort(reason);
    if (scenario === "requester-cancel") requesterSignal.abort(reason);
    if (scenario === "requester-cancel" || scenario === "fault-and-close" || scenario === "shared-cancel") void owner.close();
    gate.resolve();
    expect(await pending).toBe(reason);
    if (scenario === "fault") {
      expect(await owner.read(8, 1)).toEqual(Uint8Array.of(37));
      await requester.write(8, Uint8Array.of(42));
      expect(await owner.read(8, 1)).toEqual(Uint8Array.of(37));
      expect(await requester.read(8, 1)).toEqual(Uint8Array.of(42));
    }
  } finally {
    gate.resolve();
    await Promise.all([owner.close(), requester.close()]);
    await fs.destroy();
  }
  expect(cache.residentBytes).toBe(0);
  expect(live).toBe(0);
  expect(close).toHaveBeenCalledTimes(open.mock.results.length);
});
