import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createDeviceFuseFileSystem, type FuseDescriptorSource } from "../src/fs/devices/fuse.js";
import { openFuseFile, resolveFusePath, writeFuseFile } from "../src/fs/fuse-runtime.js";

it("validates descriptor metadata against its selected handle after lookup retirement", async () => {
  const backing = createMemoryFuseFileSystem();
  await writeFuseFile(backing, "/live", Uint8Array.of(1));
  await writeFuseFile(backing, "/selected", Uint8Array.of(2, 3));
  const live = await openFuseFile(backing, "/live", { flag: "r" });
  const selected = await openFuseFile(backing, "/selected", { flag: "r", access: "readwrite" });
  const source: FuseDescriptorSource = {
    identity: {},
    getattr: options => backing.getattr(live.ino, live.fh, options),
    async access() {},
    async open() {
      return {
        getattr: (options: Parameters<typeof backing.getattr>[2]) => backing.getattr(selected.ino, selected.fh, options),
        read: (offset: bigint, size: number) => backing.read(selected.ino, selected.fh, offset, size),
        async release() {},
      };
    },
  };
  const fs = createDeviceFuseFileSystem(backing, new Map([[3, source]]));
  try {
    const entry = await resolveFusePath(fs, "/dev/fd/3");
    const fh = await fs.open(entry.ino);
    await entry.forget();
    try {
      const before = await fs.getattr(entry.ino, fh);
      expect(before.size).toBe(2n);
      expect((await fs.getattr(entry.ino, fh, { expected: before.revision! })).size).toBe(2n);
      await expect(fs.getattr(entry.ino, fh, { expected: live.attr.revision! })).rejects.toMatchObject({ code: "EAGAIN" });
      await backing.write!(selected.ino, selected.fh, 0n, Uint8Array.of(4));
      await expect(fs.getattr(entry.ino, fh, { expected: before.revision! })).rejects.toMatchObject({ code: "EAGAIN" });
    } finally { await fs.release(entry.ino, fh); }
  } finally { await fs.destroy(); await live.release(); await selected.release(); await backing.destroy(); }
});
