import { expect, it } from "vitest";
import type { FuseFileSystem, FuseStat } from "../src/contracts/fuse.js";
import { scopeFuseFileSystem } from "../src/fs/fuse-scoped.js";

for (const first of ["caller", "scope"] as const) {
  it(`keeps completed native request signals linked to their ${first} owner`, async () => {
    const scope = new AbortController();
    const caller = new AbortController();
    let effective: AbortSignal | undefined;
    const backing = {
      root: {},
      async getattr(_ino, _fh, options) {
        effective = options!.signal!;
        return { type: "directory", size: 0n };
      }
    } as FuseFileSystem;
    const fs = scopeFuseFileSystem(backing, () => {}, scope.signal);
    try {
      await fs.getattr(fs.root, undefined, { signal: caller.signal });
      expect(effective?.aborted).toBe(false);
      const [earlier, later] = first === "caller" ? [caller, scope] : [scope, caller];
      earlier.abort(false);
      later.abort("later");
      expect(effective?.aborted).toBe(true);
      expect(effective?.reason).toBe(false);
    } finally { await fs.destroy(); }
  });
}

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
