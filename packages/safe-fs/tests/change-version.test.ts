import { expect, test, vi } from "vitest";
import { MemoryFileSystem } from "../src/fs/memory/index.js";
import { createMountFuseFileSystem } from "../src/fs/mount/fuse.js";
import { createReadOnlyFileSystem } from "../src/fs/readonly/index.js";
import { createOverlayFuseFileSystem } from "../src/fs/overlay/fuse.js";
import { createQuotaFuseFileSystem } from "../src/fs/quota/fuse.js";
import { createDeviceFuseFileSystem } from "../src/fs/devices/fuse.js";
import { scopeFuseFileSystem } from "../src/fs/fuse-scoped.js";
import { resolveFuseIdentity } from "../src/fs/fuse-identity.js";
import { statFusePath, writeFuseFile } from "../src/fs/fuse-runtime.js";

for (const wrapper of ["memory", "readonly", "mount", "overlay", "quota", "devices", "scope"] as const) {
  test(`${wrapper} exposes stable display versions for same-size writes within one clock tick`, async () => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(1_700_000_000_000);
    const storage = new MemoryFileSystem();
    const memory = storage.fuse!;
    const lower = new MemoryFileSystem().fuse!;
    const fs = wrapper === "readonly" ? createReadOnlyFileSystem(storage).fuse!
      : wrapper === "mount" ? createMountFuseFileSystem([{ path: "/", core: memory, readOnly: false }])
        : wrapper === "overlay" ? createOverlayFuseFileSystem(memory, lower, { whiteouts: new Set(), opaque: new Set(), hidden: new Set(), maxBufferBytes: Infinity, mutate: (_options, operation) => operation() })
          : wrapper === "quota" ? createQuotaFuseFileSystem(memory, { maxBytes: 100 })
            : wrapper === "devices" ? createDeviceFuseFileSystem(memory)
              : wrapper === "scope" ? scopeFuseFileSystem(memory, () => {}, new AbortController().signal) : memory;
    try {
      await writeFuseFile(memory, "/file", Uint8Array.of(1));
      const before = await statFusePath(fs, "/file");
      expect(typeof before.changeVersion).toBe("bigint");
      expect((await statFusePath(fs, "/file")).changeVersion).toBe(before.changeVersion);
      expect(before.changeVersion).toBe((await statFusePath(memory, "/file")).changeVersion);
      await writeFuseFile(memory, "/file", Uint8Array.of(2));
      const after = await statFusePath(fs, "/file");
      for (const key of ["identityDomain", "dev", "ino", "size", "mode", "mtimeNs", "ctimeNs"] as const) {
        expect(after[key], key).toBe(before[key]);
      }
      expect(after.changeVersion).not.toBe(before.changeVersion);
      expect(after.changeVersion).toBe((await statFusePath(memory, "/file")).changeVersion);
      expect(after.revision).not.toBe(before.revision);
    } finally {
      clock.mockRestore();
      await fs.destroy();
      await memory.destroy();
      await lower.destroy();
    }
  });
}

test("a saturated memory version is unknown instead of a stale display counter", async () => {
  const fs = new MemoryFileSystem().fuse!;
  try {
    const identity = await resolveFuseIdentity(fs, fs.root, {});
    expect(typeof identity?.node).toBe("object");
    if (!identity || typeof identity.node !== "object") throw new Error("memory identity unavailable");
    Reflect.set(identity.node, "revision", Number.MAX_SAFE_INTEGER);
    expect((await fs.getattr(fs.root)).changeVersion).toBe(BigInt(Number.MAX_SAFE_INTEGER));
    await writeFuseFile(fs, "/file", Uint8Array.of(1));
    expect(Object.hasOwn(await fs.getattr(fs.root), "changeVersion")).toBe(false);
  } finally { await fs.destroy(); }
});
