import { expect, it, vi } from "vitest";
import { FsError } from "../src/contracts/errors.js";
import { scopeFuseFileSystem } from "../src/fs/fuse-scoped.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createOverlayFuseFileSystem } from "../src/fs/overlay/index.js";
import { createQuotaFuseFileSystem } from "../src/fs/quota/index.js";
import { createNodeFsBridge } from "../src/node/filesystem.js";

const bytes = (value: string) => new TextEncoder().encode(value);

it.each(["overlay", "scope", "quota"])("%s keeps deleted lower files hidden across ancestor renames", async kind => {
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
  const overlay = createOverlayFuseFileSystem({ upper, lower });
  const fs = kind === "scope" ? scopeFuseFileSystem(overlay, () => {}, new AbortController().signal)
    : kind === "quota" ? createQuotaFuseFileSystem(overlay, { maxBytes: 1048576 }) : overlay;
  const seed = createNodeFsBridge(lower), bridge = createNodeFsBridge(fs);
  try {
    await seed.mkdir("/a");
    await seed.writeFile("/a/hidden", "lower bytes");
    await bridge.unlink("/a/hidden");
    await bridge.mkdir("/container");
    await bridge.rename("/a", "/container/a");
    expect(await bridge.readdir("/container/a")).toEqual([]);
    await expect(bridge.lstat("/container/a/hidden")).rejects.toMatchObject({ code: "ENOENT" });
    await bridge.rename("/container", "/moved");
    expect(await bridge.readdir("/moved/a")).toEqual([]);
    await expect(bridge.lstat("/moved/a/hidden")).rejects.toMatchObject({ code: "ENOENT" });
    await expect(bridge.readFile("/moved/a/hidden")).rejects.toMatchObject({ code: "ENOENT" });
    expect(await seed.readFile("/a/hidden", "utf8")).toBe("lower bytes");
  } finally {
    if (fs !== overlay) await fs.destroy();
    await overlay.destroy(); await lower.destroy(); await upper.destroy();
  }
});

it("keeps retained lower directories opaque after failed, repeated and nested ancestor moves", async () => {
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
  const fs = createOverlayFuseFileSystem({ upper, lower });
  const seed = createNodeFsBridge(lower), bridge = createNodeFsBridge(fs);
  try {
    await seed.mkdir("/a");
    await seed.writeFile("/a/hidden", "lower bytes");
    await seed.writeFile("/a/visible", "copied bytes");
    await bridge.unlink("/a/hidden");
    const retained = await fs.lookup(fs.root, bytes("a"));
    const dh = await fs.opendir(retained.ino);
    await fs.forget(retained.ino, 1);
    try {
      await bridge.mkdir("/container");
      await bridge.rename("/a", "/container/a");
      const rename = vi.spyOn(upper, "rename").mockRejectedValueOnce(new FsError("EIO"));
      try { await expect(bridge.rename("/container", "/moved")).rejects.toMatchObject({ code: "EIO" }); }
      finally { rename.mockRestore(); }
      expect(await bridge.readdir("/container/a")).toEqual(["visible"]);
      await expect(fs.lookup(retained.ino, bytes("hidden"))).rejects.toMatchObject({ code: "ENOENT" });
      await bridge.rename("/container", "/moved");
      await expect(fs.lookup(retained.ino, bytes("hidden"))).rejects.toMatchObject({ code: "ENOENT" });
      await bridge.mkdir("/outer");
      await bridge.rename("/moved", "/outer/container");
      await bridge.rename("/outer", "/final");
      await bridge.rename("/final/container/a", "/child");
      await expect(fs.lookup(retained.ino, bytes("hidden"))).rejects.toMatchObject({ code: "ENOENT" });
      const reopened = await fs.opendir(retained.ino);
      try {
        const page = await fs.readdir(retained.ino, reopened, 0n, 10);
        expect(page.entries.map(entry => new TextDecoder().decode(entry.name))).toEqual(["visible"]);
      } finally { await fs.releasedir(retained.ino, reopened); }
      // Namespace mutations invalidate existing directory cookies.
      await expect(fs.readdir(retained.ino, dh, 0n, 10)).rejects.toMatchObject({ code: "EAGAIN" });
      expect(await bridge.readdir("/child")).toEqual(["visible"]);
      expect(await bridge.readFile("/child/visible", "utf8")).toBe("copied bytes");
      await expect(bridge.readFile("/child/hidden")).rejects.toMatchObject({ code: "ENOENT" });
      await bridge.mkdir("/a");
      expect(await bridge.readdir("/a")).toEqual([]);
      expect(await seed.readFile("/a/hidden", "utf8")).toBe("lower bytes");
      expect(await seed.readFile("/a/visible", "utf8")).toBe("copied bytes");
    } finally { await fs.releasedir(retained.ino, dh); }
  } finally { await fs.destroy(); await lower.destroy(); await upper.destroy(); }
});
