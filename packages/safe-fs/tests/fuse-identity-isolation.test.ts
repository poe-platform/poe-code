import { expect, test } from "vitest";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { compareFuseInodes, registerFuseIdentity } from "../src/fs/fuse-identity.js";

for (const firstIsolated of [false, true]) for (const secondIsolated of [false, true]) {
  for (const sameView of [false, true]) test(`distinct storage requires both ownership proofs: ${firstIsolated}/${secondIsolated}, same view ${sameView}`, async () => {
    const first = createMemoryFuseFileSystem(), second = createMemoryFuseFileSystem();
    const child = await first.mkdir!(first.root, new TextEncoder().encode("remote"), 0o700);
    const left = { domain: {}, node: {}, ...(firstIsolated ? { isolated: true as const } : {}) };
    const right = { domain: {}, node: {}, ...(secondIsolated ? { isolated: true as const } : {}) };
    // The unqualified domain can forward writes to the first domain. Different
    // domain tokens alone cannot justify destructive copy or replacement.
    registerFuseIdentity(first, async (ino, options) => {
      await first.getattr(ino, undefined, options);
      return ino === first.root ? left : right;
    });
    registerFuseIdentity(second, async (ino, options) => {
      await second.getattr(ino, undefined, options);
      return right;
    });
    try {
      const expected = firstIsolated && secondIsolated ? false : undefined;
      if (sameView) {
        expect(await first.sameInode!(first.root, child.ino)).toBe(expected);
        expect(await first.sameInode!(child.ino, first.root)).toBe(expected);
      } else {
        expect(await compareFuseInodes(first, first.root, second, second.root, {})).toBe(expected);
        expect(await compareFuseInodes(second, second.root, first, first.root, {})).toBe(expected);
      }
    } finally { await first.forget(child.ino, 1); await first.destroy(); await second.destroy(); }
  });
}
