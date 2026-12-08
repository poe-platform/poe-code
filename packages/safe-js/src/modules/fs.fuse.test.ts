import { describe, it, expect, vi } from "vitest";
import { createMemoryFileSystem, createMountFileSystem, createOverlayFileSystem } from "@poe-code/safe-fs/core";
import { makeFsModule } from "./fs.js";

describe("native FUSE guest filesystem", () => {
  it("uses retained native authority for reads, mutations and metadata", async () => {
    const memory = createMemoryFileSystem();
    await memory.mkdir("/work");
    const core = memory.fuse!;
    for (const name of ["readFile", "writeFile", "stat", "mkdir", "readdir", "open"] as const)
      Object.defineProperty(memory, name, {
        value() {
          throw new Error("legacy facade called");
        }
      });
    const fs = makeFsModule({ adapter: core, cwd: "/work" });
    await fs.writeFile("file", "first", "utf8");
    await fs.appendFile("file", "+next", "utf8");
    expect(await fs.readFile("file", "utf8")).toBe("first+next");
    expect((await fs.stat("file")).size).toBe(10);
    await fs.mkdir("dir");
    await fs.copyFile("file", "dir/copy");
    expect(await fs.readdir("dir")).toEqual(["copy"]);
    await fs.rename("dir/copy", "dir/moved");
    await fs.rm("dir", { recursive: true });
    expect(await fs.readdir("/work")).toEqual(["file"]);
  });

  it("confines native root traversal and leaves outside targets untouched", async () => {
    const memory = createMemoryFileSystem();
    await memory.mkdir("/work");
    await memory.writeFile("/outside", new TextEncoder().encode("outside"));
    await memory.symlink("../outside", "/work/escape");
    const fs = makeFsModule({ adapter: memory.fuse!, root: "/work" });
    await fs.writeFile("inside", "safe", "utf8");
    await expect(fs.readFile("escape", "utf8")).rejects.toBeDefined();
    await expect(fs.writeFile("../outside", "unsafe", "utf8")).rejects.toBeDefined();
    expect(new TextDecoder().decode(await memory.readFile("/outside"))).toBe("outside");
  });
  it("preserves the copy failure while retiring all retained resources", async () => {
    const memory = createMemoryFileSystem();
    await memory.writeFile("/input", new TextEncoder().encode("bytes"));
    const core = memory.fuse!;
    const primary = new Error("source failed"),
      cleanup = new Error("release failed");
    vi.spyOn(core, "read").mockRejectedValue(primary);
    const release = core.release.bind(core);
    vi.spyOn(core, "release").mockImplementation(async (...args) => {
      await release(...args);
      throw cleanup;
    });
    const forget = vi.spyOn(core, "forget");
    await expect(makeFsModule({ adapter: core }).copyFile("/input", "/output")).rejects.toBe(
      primary
    );
    expect(forget).toHaveBeenCalled();
    await expect(memory.stat("/output")).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("rejects unsupported retry requests and invalid metadata before mutations", async () => {
    const memory = createMemoryFileSystem();
    await memory.writeFile("/input", new TextEncoder().encode("bytes"));
    const core = memory.fuse!,
      remove = vi.spyOn(core, "unlink"),
      metadata = vi.spyOn(core, "setattr");
    const fs = makeFsModule({ adapter: core });
    await expect(fs.rm("/input", { maxRetries: 1 })).rejects.toMatchObject({ code: "ENOTSUP" });
    await expect(fs.chmod("/input", "600invalid")).rejects.toThrow(TypeError);
    await expect(fs.utimes("/input", null as never, 0)).rejects.toThrow(TypeError);
    expect(remove).not.toHaveBeenCalled();
    expect(metadata).not.toHaveBeenCalled();
  });
  it("preserves mounted symlink domains beneath the guest root", async () => {
    const backend = createMemoryFileSystem();
    await backend.mkdir("/work");
    await backend.writeFile("/work/input", new TextEncoder().encode("inside"));
    await backend.symlink("/work/input", "/work/absolute");
    const memory = createMemoryFileSystem();
    await memory.writeFile("/input", new TextEncoder().encode("outside"));
    const mounts = createMountFileSystem({ root: memory, mounts: { "/mnt": backend } });
    expect(await makeFsModule({ adapter: mounts.fuse!, root: "/mnt/work" }).readFile("absolute", "utf8")).toBe("inside");
    expect(await makeFsModule({ adapter: mounts.fuse!, root: "/" }).readFile("/mnt/work/absolute", "utf8")).toBe("inside");
  });

  it("copies over a lower overlay file using guarded replacement without changing the lower layer", async () => {
    const lower = createMemoryFileSystem(), upper = createMemoryFileSystem();
    await lower.writeFile("/input", new TextEncoder().encode("new"));
    await lower.writeFile("/output", new TextEncoder().encode("old"));
    const overlay = createOverlayFileSystem({ lower, upper });
    const fs = makeFsModule({ adapter: overlay.fuse! });
    await fs.copyFile("/input", "/output");
    expect(await fs.readFile("/output", "utf8")).toBe("new");
    expect(new TextDecoder().decode(await lower.readFile("/output"))).toBe("old");
    expect(new TextDecoder().decode(await upper.readFile("/output"))).toBe("new");
  });

  it("preserves destination hardlink aliases when native copy can preserve identity", async () => {
    const memory = createMemoryFileSystem();
    await memory.writeFile("/input", new TextEncoder().encode("new"));
    await memory.writeFile("/output", new TextEncoder().encode("old"));
    await memory.link("/output", "/alias");
    const before = await memory.stat("/output"), fs = makeFsModule({ adapter: memory.fuse! });
    await fs.copyFile("/input", "/output");
    expect(await fs.readFile("/alias", "utf8")).toBe("new");
    expect((await memory.stat("/output")).ino).toBe(before.ino);
  });

  it("rejects lower overlay hardlinks before copying rather than splitting their aliases", async () => {
    const lower = createMemoryFileSystem(), upper = createMemoryFileSystem();
    await lower.writeFile("/input", new TextEncoder().encode("new"));
    await lower.writeFile("/output", new TextEncoder().encode("old"));
    await lower.link("/output", "/alias");
    const overlay = createOverlayFileSystem({ lower, upper }), core = overlay.fuse!;
    const open = vi.spyOn(core, "open"), publish = vi.spyOn(core, "publish");
    await expect(makeFsModule({ adapter: core }).copyFile("/input", "/output")).rejects.toMatchObject({ code: "ENOTSUP" });
    expect(open).not.toHaveBeenCalled(); expect(publish).not.toHaveBeenCalled();
    expect(await upper.readdir("/")).toEqual([]);
    expect(new TextDecoder().decode(await lower.readFile("/alias"))).toBe("old");
  });

  it("refuses replacement when destination link count is unknown and identity cannot be preserved", async () => {
    const memory = createMemoryFileSystem();
    await memory.writeFile("/input", new TextEncoder().encode("new"));
    await memory.writeFile("/output", new TextEncoder().encode("old"));
    const core = memory.fuse!, open = vi.spyOn(core, "open"), publish = vi.spyOn(core, "publish");
    const fs = new Proxy(core, { get(target, key) {
      if (key === "lookup") return async (...args: Parameters<typeof core.lookup>) => {
        const entry = await core.lookup(...args), { nlink: ignored, ...attr } = entry.attr;
        return { ...entry, attr: { ...attr, preserveIdentityPublication: false } };
      };
      const value = Reflect.get(target, key, target);
      return typeof value === "function" ? value.bind(target) : value;
    } });
    await expect(makeFsModule({ adapter: fs }).copyFile("/input", "/output")).rejects.toMatchObject({ code: "ENOTSUP" });
    expect(open).not.toHaveBeenCalled(); expect(publish).not.toHaveBeenCalled();
    expect(new TextDecoder().decode(await memory.readFile("/output"))).toBe("old");
  });

});
