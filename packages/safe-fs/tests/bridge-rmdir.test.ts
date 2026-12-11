import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FuseFileSystem } from "../src/contracts/fuse.js";
import { FsError } from "../src/contracts/errors.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createMountFuseFileSystem } from "../src/fs/mount/fuse.js";
import { createOverlayFuseFileSystem } from "../src/fs/overlay/fuse.js";
import { createQuotaFuseFileSystem } from "../src/fs/quota/fuse.js";
import { scopeFuseFileSystem } from "../src/fs/fuse-scoped.js";
import { resolveFusePath } from "../src/fs/fuse-runtime.js";
import { createNodeFsBridge } from "../src/node/filesystem.js";

for (const kind of ["memory", "scoped", "mounted", "quota", "overlay-upper", "overlay-lower"]) {
  describe(`Node rmdir: ${kind}`, () => {
    let raw: FuseFileSystem, empty: FuseFileSystem, fs: FuseFileSystem;
    let bridge: ReturnType<typeof createNodeFsBridge>;

    beforeEach(async () => {
      raw = createMemoryFuseFileSystem();
      empty = createMemoryFuseFileSystem();
      const seed = createNodeFsBridge(raw);
      await seed.mkdir("/dir");
      await seed.mkdir("/empty");
      await seed.writeFile("/file", "preserved");
      await seed.symlink("/dir", "/link");
      await seed.symlink("/missing", "/dangling");
      fs = kind === "scoped" ? scopeFuseFileSystem(raw, () => {}, new AbortController().signal)
        : kind === "mounted" ? createMountFuseFileSystem([{ path: "/", core: raw, readOnly: false }])
        : kind === "quota" ? createQuotaFuseFileSystem(raw, { maxBytes: 64 })
        : kind === "overlay-upper" ? createOverlayFuseFileSystem({ upper: raw, lower: empty })
        : kind === "overlay-lower" ? createOverlayFuseFileSystem({ upper: empty, lower: raw }) : raw;
      bridge = createNodeFsBridge(fs);
    });

    afterEach(async () => {
      if (fs !== raw) await fs.destroy();
      await empty.destroy();
      await raw.destroy();
    });

    it("rejects a nonempty directory without collecting its children", async () => {
      const seed = createNodeFsBridge(raw);
      for (let index = 0; index < 512; index++) await seed.writeFile(`/dir/f${index}`, "");
      const readdir = raw.readdir;
      let entries = 0;
      raw.readdir = async function (...args) {
        const result = await readdir.apply(this, args);
        entries += result.entries.length;
        return result;
      };
      try {
        await expect(bridge.rmdir("/dir")).rejects.toMatchObject({ code: "ENOTEMPTY" });
        expect(entries).toBeLessThanOrEqual(256);
      } finally { raw.readdir = readdir; }
      expect(await bridge.readdir("/dir")).toHaveLength(512);
    });

    it("preserves path errors and the namespace on refusal", async () => {
      await createNodeFsBridge(raw).writeFile("/dir/child", "child");
      const names = await bridge.readdir("/");
      for (const [path, code] of [
        ["/dir/.", "EINVAL"], ["/dir/./", "EINVAL"], ["/empty/.", "EINVAL"],
        ["/file", "ENOTDIR"], ["/link", "ENOTDIR"], ["/dangling", "ENOTDIR"],
        ["/missing", "ENOENT"], ["/missing/child", "ENOENT"], ["/file/child", "ENOTDIR"],
        ["/missing/..", "ENOENT"], ["/file/..", "ENOTDIR"], ["/dangling/..", "ENOENT"],
      ] as const) {
        await expect(bridge.rmdir(path)).rejects.toMatchObject({ code });
      }
      expect(await bridge.readdir("/")).toEqual(names);
      expect(await bridge.readFile("/file", "utf8")).toBe("preserved");
      expect(await bridge.readFile("/dir/child", "utf8")).toBe("child");
      expect(await bridge.readlink("/link")).toBe("/dir");
      expect(await bridge.readlink("/dangling")).toBe("/missing");
    });

    it("rejects terminal dotdot without listing or removing either directory", async () => {
      const seed = createNodeFsBridge(raw);
      await seed.mkdir("/dir/child");
      await seed.symlink("/dir/child", "/child-link");
      const readdir = vi.spyOn(raw, "readdir");
      const rmdir = vi.spyOn(raw, "rmdir");
      try {
        for (const path of ["/dir/child/..", "/dir/child/..///", "/child-link/..", Buffer.from("/dir/child/..")]) {
          await expect(bridge.rmdir(path)).rejects.toMatchObject({ code: "ENOTEMPTY", syscall: "rmdir" });
        }
        expect(readdir).not.toHaveBeenCalled();
        expect(rmdir).not.toHaveBeenCalled();
      } finally { readdir.mockRestore(); rmdir.mockRestore(); }
      expect(await bridge.readdir("/dir")).toEqual(["child"]);
      expect(await bridge.readdir("/dir/child")).toEqual([]);
      await bridge.rmdir("/dir/child");
      await bridge.rmdir("/dir");
      await expect(bridge.lstat("/dir")).rejects.toMatchObject({ code: "ENOENT" });
    });

    it("keeps retry refusals, empty removal and recursive removal", async () => {
      // Node 25 types removed these legacy options; the bridge still supports them.
      for (const recursive of [false, true]) {
        for (const options of [{ maxRetries: 1 }, { retryDelay: 0 }]) {
          await expect(Reflect.apply(bridge.rmdir, bridge, ["/empty", { recursive, ...options }])).rejects.toMatchObject({ code: "ENOTSUP" });
          expect((await bridge.lstat("/empty")).isDirectory()).toBe(true);
        }
        for (const path of ["/file", "/link", "/dangling"]) {
          await expect(Reflect.apply(bridge.rmdir, bridge, [path, { recursive }])).rejects.toMatchObject({ code: "ENOTDIR" });
        }
      }
      await Reflect.apply(bridge.rmdir, bridge, ["/empty", { maxRetries: 0 }]);
      await expect(bridge.lstat("/empty")).rejects.toMatchObject({ code: "ENOENT" });
      await bridge.mkdir("/dir/nested");
      await bridge.writeFile("/dir/nested/child", "child");
      await Reflect.apply(bridge.rmdir, bridge, ["/dir", { recursive: true }]);
      await expect(bridge.lstat("/dir")).rejects.toMatchObject({ code: "ENOENT" });
      expect(await bridge.readFile("/file", "utf8")).toBe("preserved");
      expect(await bridge.readlink("/link")).toBe("/dir");
    });
  });
}

it("preserves search denial and cancellation without removing entries", async () => {
  const fs = createMemoryFuseFileSystem();
  const bridge = createNodeFsBridge(fs);
  try {
    await bridge.mkdir("/parent/child", { recursive: true });
    const denied = createNodeFsBridge({ ...fs, async access() { throw new FsError("EACCES"); } });
    await expect(denied.rmdir("/parent/child")).rejects.toMatchObject({ code: "EACCES" });
    await expect(denied.rmdir("/parent/child/..")).rejects.toMatchObject({ code: "EACCES" });
    const reason = new Error("cancelled");
    const cancelled = createNodeFsBridge(fs, { signal: AbortSignal.abort(reason) });
    await expect(cancelled.rmdir("/parent/child")).rejects.toMatchObject({ code: "ABORT_ERR" });
    await expect(cancelled.rmdir("/parent/child/..")).rejects.toMatchObject({ code: "ABORT_ERR" });
    expect(await bridge.readdir("/parent")).toEqual(["child"]);
  } finally { await fs.destroy(); }
});

it("checks search permission on the directory before terminal dotdot", async () => {
  const fs = createMemoryFuseFileSystem();
  const bridge = createNodeFsBridge(fs);
  try {
    await bridge.mkdir("/parent/child", { recursive: true });
    const child = await resolveFusePath(fs, "/parent/child");
    try {
      const denied = createNodeFsBridge({ ...fs, async access(...args) {
        if (args[0] === child.ino) throw new FsError("EACCES");
        return fs.access(...args);
      } });
      await expect(denied.rmdir("/parent/child/..")).rejects.toMatchObject({ code: "EACCES" });
    } finally { await child.forget(); }
    expect(await bridge.readdir("/parent")).toEqual(["child"]);
  } finally { await fs.destroy(); }
});
