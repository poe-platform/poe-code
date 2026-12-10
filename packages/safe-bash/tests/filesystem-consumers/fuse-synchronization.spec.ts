import { test } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs";

const bytes = (s: string) => new TextEncoder().encode(s);
import { expect, vi } from "vitest";
import { openFuseFile } from "@poe-code/safe-fs";
import { createDeviceFuseFileSystem } from "@poe-code/safe-fs";
import { createOverlayFuseFileSystem } from "@poe-code/safe-fs";
import { createReadOnlyFuseFileSystem } from "@poe-code/safe-fs/fs/readonly";
import { createWebDavFuseFileSystem } from "@poe-code/safe-fs";
import { descriptorFileSystem } from "../../src/shell/descriptor-filesystem.js";

for (const synchronization of ["data", "all"] as const) {
  test(`overlay refuses ${synchronization} before copying a lower file`, async () => {
    const upper = createMemoryFuseFileSystem(), lower = createMemoryFuseFileSystem();
    await writeFuseFile(lower, "/file", bytes("lower"));
    const unsupported = { ...upper }; delete unsupported.fsync;
    const fs = createOverlayFuseFileSystem({ upper: unsupported, lower });
    const publish = vi.spyOn(unsupported, "publish");
    try {
      await expect(openFuseFile(fs, "/file", { flag: "w", synchronization })).rejects.toMatchObject({ code: "ENOTSUP" });
      await expect(openFuseFile(fs, "/new", { flag: "w", synchronization })).rejects.toMatchObject({ code: "ENOTSUP" });
      expect(publish).not.toHaveBeenCalled();
      await expect(readFuseFile(upper, "/file")).rejects.toMatchObject({ code: "ENOENT" });
      expect(await readFuseFile(lower, "/file")).toEqual(bytes("lower"));
    } finally { await fs.destroy(); await upper.destroy(); await lower.destroy(); }
  });
  test(`read-only wrapper preserves ${synchronization} admission on reads`, async () => {
    const backing = createMemoryFuseFileSystem();
    await writeFuseFile(backing, "/file", bytes("data"));
    const open = vi.spyOn(backing, "open"), fs = createReadOnlyFuseFileSystem(backing);
    try {
      const file = await openFuseFile(fs, "/file", { flag: "r", synchronization });
      await file.release();
      expect(open).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ synchronization }));
    } finally { await fs.destroy(); await backing.destroy(); }
  });
  test(`WebDAV refuses ${synchronization} before transport or acquisition`, async () => {
    const fetch = vi.fn();
    const fs = createWebDavFuseFileSystem({ baseUrl: "https://example.test/dav/", fetch });
    try {
      await expect(Promise.resolve().then(() => fs.open(fs.root, { synchronization }))).rejects.toMatchObject({ code: "ENOTSUP" });
      await expect(fs.create!(fs.root, bytes("new"), { flag: "w", synchronization })).rejects.toMatchObject({ code: "ENOTSUP" });
      expect(fetch).not.toHaveBeenCalled();
    } finally { await fs.destroy(); }
  });
  test(`descriptor ${synchronization} refusal never acquires an input iterator or writes output`, async () => {
    const backing = createMemoryFuseFileSystem(), iterator = vi.fn(), write = vi.fn();
    const devices = createDeviceFuseFileSystem(backing);
    const fs = descriptorFileSystem(devices, { stdin: { [Symbol.asyncIterator]: iterator }, stdout: { write }, stderr: { write } }, 1024, () => { throw new Error("limit"); }, []);
    try {
      for (const path of ["/dev/stdin", "/dev/stdout", "/dev/null"]) await expect(openFuseFile(fs, path, { flag: "r", synchronization })).rejects.toMatchObject({ code: "ENOTSUP" });
      expect(iterator).not.toHaveBeenCalled(); expect(write).not.toHaveBeenCalled();
    } finally { await fs.destroy(); await devices.destroy(); await backing.destroy(); }
  });
}
