import { describe, it, expect, vi } from "vitest";
import { createMemoryFileSystem, createMountFileSystem } from "@poe-code/safe-fs/core";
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

});
