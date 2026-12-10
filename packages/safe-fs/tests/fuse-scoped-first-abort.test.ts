import { expect, it } from "vitest";
import type { FuseFileSystem, FuseStat } from "../src/contracts/fuse.js";
import { scopeFuseFileSystem } from "../src/fs/fuse-scoped.js";

it("reuses cancellation ancestry for repeated calls with the same owners", async () => {
  const scope = new AbortController();
  const caller = new AbortController();
  const other = new AbortController();
  const signals = new Set<AbortSignal>();
  let calls = 0;
  const backing = {
    root: {},
    async getattr(_ino, _fh, options) {
      signals.add(options!.signal!);
      return { type: "directory", size: BigInt(++calls) };
    }
  } as FuseFileSystem;
  const fs = scopeFuseFileSystem(backing, () => {}, scope.signal);
  try {
    for (let index = 0; index < 100; index++) {
      expect((await fs.getattr(fs.root, undefined, { signal: caller.signal })).size).toBe(BigInt(index + 1));
    }
    expect(signals.size).toBe(1);
    await fs.getattr(fs.root, undefined, { signal: other.signal });
    expect(signals.size).toBe(2);
    const [first, second] = [...signals];
    caller.abort(false);
    expect(first!.reason).toBe(false);
    expect(second!.aborted).toBe(false);
    scope.abort("later");
    expect(first!.reason).toBe(false);
    expect(second!.reason).toBe("later");
  } finally { await fs.destroy(); }
});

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
