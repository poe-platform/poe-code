import { expect, test, vi } from "vitest";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createDeviceFuseFileSystem } from "../src/fs/devices/fuse.js";
import { createOverlayFuseFileSystem } from "../src/fs/overlay/fuse.js";
import { scopeFuseFileSystem } from "../src/fs/fuse-scoped.js";
import { readFuseFile, writeFuseFile } from "../src/fs/fuse-runtime.js";

for (const race of [false, true]) {
  test(`overlay preserves exclusive creation through scoped devices, lower race=${race}`, async () => {
    const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
    const devices = createDeviceFuseFileSystem(lower);
    const descriptors = createDeviceFuseFileSystem(devices, { get: () => undefined, keys: () => [] });
    const scoped = scopeFuseFileSystem(descriptors, () => {}, new AbortController().signal);
    const overlay = createOverlayFuseFileSystem({ lower: scoped, upper });
    const bytes = new TextEncoder().encode("original");
    if (race) {
      const create = upper.create!.bind(upper);
      vi.spyOn(upper, "create").mockImplementationOnce(async (...args) => {
        await writeFuseFile(lower, "/temporary", bytes);
        return create(...args);
      });
    }
    try {
      const writing = writeFuseFile(overlay, "/temporary", bytes, { flag: "wx" });
      if (race) {
        await expect(writing).rejects.toMatchObject({ code: "EAGAIN" });
        expect(await readFuseFile(lower, "/temporary")).toEqual(bytes);
        await expect(readFuseFile(upper, "/temporary")).rejects.toMatchObject({ code: "ENOENT" });
      } else {
        await writing;
        expect(await readFuseFile(overlay, "/temporary")).toEqual(bytes);
        await expect(writeFuseFile(overlay, "/temporary", new Uint8Array(), { flag: "wx" })).rejects.toMatchObject({ code: "EEXIST" });
        await expect(readFuseFile(lower, "/temporary")).rejects.toMatchObject({ code: "ENOENT" });
      }
      await expect(writeFuseFile(overlay, "/dev/null", bytes, { flag: "wx" })).rejects.toMatchObject({ code: "EEXIST" });
    } finally {
      await overlay.destroy(); await scoped.destroy(); await descriptors.destroy();
      await devices.destroy(); await upper.destroy(); await lower.destroy();
    }
  });
}
