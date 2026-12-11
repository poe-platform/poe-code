import { getEventListeners } from "node:events";
import { expect, it } from "vitest";
import type { FuseFileSystem, FuseStat } from "../src/contracts/fuse.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { openFuseFile, writeFuseFile } from "../src/fs/fuse-runtime.js";
import { scopeFuseFileSystem } from "../src/fs/fuse-scoped.js";

it.each(["fresh", "reused"] as const)("detaches completed reads from %s caller signals", async kind => {
  const scope = new AbortController();
  const reused = new AbortController();
  const memory = createMemoryFuseFileSystem();
  const effective: AbortSignal[] = [];
  const backing: FuseFileSystem = {
    ...memory,
    async read(...args) {
      effective.push(args[4]!.signal!);
      expect(getEventListeners(scope.signal, "abort")).toHaveLength(1);
      return memory.read(...args);
    }
  };
  const fs = scopeFuseFileSystem(backing, () => {}, scope.signal);
  try {
    await writeFuseFile(memory, "/file", Uint8Array.of(7));
    const file = await openFuseFile(fs, "/file", { flag: "r" });
    for (let index = 0; index < 100; index++) {
      const caller = kind === "fresh" ? new AbortController() : reused;
      expect(await fs.read(file.ino, file.fh, 0n, 1, { signal: caller.signal })).toEqual(Uint8Array.of(7));
      expect(getEventListeners(caller.signal, "abort")).toEqual([]);
      expect(getEventListeners(scope.signal, "abort")).toEqual([]);
      if (kind === "fresh") caller.abort("completed");
    }
    reused.abort("completed");
    scope.abort("completed");
    expect(effective.every(signal => !signal.aborted)).toBe(true);
    await file.release();
  } finally { await fs.destroy(); await memory.destroy(); }
});

it.each(["admission", "backend"] as const)("detaches signals after %s failure", async failure => {
  const scope = new AbortController();
  const caller = new AbortController();
  const reason = new Error(failure);
  const memory = createMemoryFuseFileSystem();
  const backing: FuseFileSystem = {
    ...memory,
    async getattr() { throw reason; }
  };
  const fs = scopeFuseFileSystem(backing, () => {
    expect(getEventListeners(scope.signal, "abort")).toHaveLength(1);
    expect(getEventListeners(caller.signal, "abort")).toHaveLength(1);
    if (failure === "admission") throw reason;
  }, scope.signal);
  try {
    await expect(fs.getattr(fs.root, undefined, { signal: caller.signal })).rejects.toBe(reason);
    expect(getEventListeners(caller.signal, "abort")).toEqual([]);
    expect(getEventListeners(scope.signal, "abort")).toEqual([]);
  } finally { await fs.destroy(); await memory.destroy(); }
});

for (const first of ["caller", "scope"] as const) {
  for (const reason of [false, null, 0, "", NaN]) {
    it(`preserves the first ${first} cancellation with reason ${String(reason)}`, async () => {
      const scope = new AbortController();
      const caller = new AbortController();
      const entered = Promise.withResolvers<AbortSignal>();
      const result = Promise.withResolvers<FuseStat>();
      const backing = {
        root: {},
        getattr(_ino, _fh, options) {
          entered.resolve(options!.signal!);
          return result.promise;
        }
      } as FuseFileSystem;
      const fs = scopeFuseFileSystem(backing, () => {}, scope.signal);
      try {
        const pending = fs.getattr(fs.root, undefined, { signal: caller.signal });
        const effective = await entered.promise;
        const [earlier, later] = first === "caller" ? [caller, scope] : [scope, caller];
        earlier.abort(reason);
        later.abort("later");
        expect(effective.reason).toBe(reason);
        result.resolve({ type: "directory", size: 0n });
        await expect(pending).rejects.toBe(reason);
      } finally {
        result.resolve({ type: "directory", size: 0n });
        await fs.destroy();
      }
    });
  }
}
