import { expect, onTestFinished, test, vi } from "vitest";
import { FsError } from "../src/contracts/errors.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createOverlayFuseFileSystem } from "../src/fs/overlay/index.js";
import { createReadOnlyFuseFileSystem } from "../src/fs/readonly/index.js";
import { statFusePath } from "../src/fs/fuse-runtime.js";
import { scopeFuseFileSystem } from "../src/fs/fuse-scoped.js";
import { createNodeFsBridge } from "../src/node/filesystem.js";

const bytes = (value: string) => new TextEncoder().encode(value);

function fixture(kind: "memory" | "scoped" | "readonly" = "memory") {
  const backing = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
  const lower = kind === "readonly" ? createReadOnlyFuseFileSystem(backing)
    : kind === "scoped" ? scopeFuseFileSystem(backing, () => {}, new AbortController().signal) : backing;
  const fs = createOverlayFuseFileSystem({ upper, lower });
  onTestFinished(async () => {
    await fs.destroy(); await upper.destroy();
    if (lower !== backing) await lower.destroy();
    await backing.destroy();
  });
  return { fs, backing, seed: createNodeFsBridge(backing), bridge: createNodeFsBridge(fs) };
}

for (const kind of ["memory", "scoped", "readonly"] as const) {
  test.each([0o000, 0o100, 0o400])(`removing an unreadable ${kind} directory preserves unrelated file metadata (mode %i)`, async mode => {
    const { fs, backing, seed, bridge } = fixture(kind);
    await seed.mkdir("/hidden", { mode });
    await seed.writeFile("/file", "content");
    await seed.link("/file", "/alias");
    const file = await fs.lookup(fs.root, bytes("file")), handle = await fs.open(file.ino);
    try {
      const before = await fs.getattr(file.ino, handle), original = await statFusePath(backing, "/hidden");
      await bridge.rmdir("/hidden");
      expect(await fs.getattr(file.ino, handle)).toEqual(before);
      expect((await bridge.lstat("/file")).nlink).toBe(2);
      expect(await bridge.readFile("/alias", "utf8")).toBe("content");
      expect(await statFusePath(backing, "/hidden")).toEqual(original);
      await expect(bridge.lstat("/hidden")).rejects.toMatchObject({ code: "ENOENT" });
      if (mode !== 0o400) await expect(seed.readdir("/hidden")).rejects.toMatchObject({ code: "EACCES" });
    } finally { await fs.release(file.ino, handle); await fs.forget(file.ino, 1); }
  });
}

for (const type of ["file", "symlink"] as const) {
  test.each([false, true])(`counts hidden ${type} aliases without directory read or search permission (parent removed: %s)`, async removeParent => {
    const { fs, backing, seed, bridge } = fixture("scoped");
    await seed.mkdir("/hidden/nested", { recursive: true });
    if (type === "file") await seed.writeFile("/file", "content");
    else await seed.symlink("target", "/file");
    await seed.link("/file", "/hidden/nested/alias");
    const file = await fs.lookup(fs.root, bytes("file"));
    try {
      await bridge.unlink("/hidden/nested/alias");
      if (removeParent) await bridge.rmdir("/hidden/nested");
      await seed.chmod("/hidden/nested", 0);
      await seed.chmod("/hidden", 0);
      const before = await statFusePath(backing, "/file", { followFinal: false });
      expect((await fs.getattr(file.ino)).nlink).toBe(1n);
      expect((await bridge.lstat("/file")).nlink).toBe(1);
      await expect(bridge.lstat("/hidden/nested")).rejects.toMatchObject({ code: "EACCES" });
      await expect(bridge.readdir("/hidden")).rejects.toMatchObject({ code: "EACCES" });
      expect(await statFusePath(backing, "/file", { followFinal: false })).toEqual(before);
      if (type === "file") expect(await bridge.readFile("/file", "utf8")).toBe("content");
      else expect(await bridge.readlink("/file")).toBe("target");
      await seed.chmod("/hidden", 0o700);
      await seed.chmod("/hidden/nested", 0o700);
      await seed.rename("/hidden/nested/alias", "/visible");
      await seed.link("/file", "/hidden/nested/alias");
      if (removeParent) await seed.link("/file", "/hidden/nested/new");
      await seed.chmod("/hidden", 0);
      expect((await fs.getattr(file.ino)).nlink).toBe(2n);
      expect((await bridge.lstat("/visible")).nlink).toBe(2);
    } finally { await fs.forget(file.ino, 1); }
  });
}

test("hidden link accounting propagates backing failures and cancellation", async () => {
  const { fs, backing, seed, bridge } = fixture();
  await seed.mkdir("/hidden");
  await seed.writeFile("/file", "content");
  await seed.link("/file", "/alias");
  const file = await fs.lookup(fs.root, bytes("file"));
  await bridge.rmdir("/hidden");
  const opendir = vi.spyOn(backing, "opendir").mockRejectedValueOnce(new FsError("EIO"));
  try {
    await expect(fs.getattr(file.ino)).rejects.toMatchObject({ code: "EIO" });
    await expect(fs.getattr(file.ino, undefined, { signal: AbortSignal.abort() })).rejects.toThrow();
  } finally { opendir.mockRestore(); await fs.forget(file.ino, 1); }
});
