import { readFuseFile, writeFuseFile, statFusePath, readFuseDirectory, mkdirFusePath, symlinkFusePath, linkFusePath } from "@poe-platform/safe-fs/core";
import { describe, it, expect, vi } from "vitest";
import { createMemoryFuseFileSystem, createMountFuseFileSystem, createOverlayFuseFileSystem } from "@poe-platform/safe-fs/core";
import { makeFsModule } from "./fs.js";

describe("native FUSE guest filesystem", () => {
  for (const operation of ["readdir", "cp"] as const) it(`preserves BOM-prefixed directory names during recursive ${operation}`, async () => {
    const memory = createMemoryFuseFileSystem();
    const fs = makeFsModule({ adapter: memory });
    try {
      await mkdirFusePath(memory, "/source/\uFEFFdirectory", { recursive: true });
      await writeFuseFile(memory, "/source/\uFEFFdirectory/\uFEFFfile", new TextEncoder().encode("content"));
      if (operation === "readdir") expect(await fs.readdir("/source", { recursive: true })).toEqual(["\uFEFFdirectory", "\uFEFFdirectory/\uFEFFfile"]);
      else {
        await fs.cp("/source", "/copy", { recursive: true });
        expect(await fs.readFile("/copy/\uFEFFdirectory/\uFEFFfile", "utf8")).toBe("content");
      }
    } finally { await memory.destroy(); }
  });

  it("treats copying a mounted alias as a no-op while preserving exclusive rejection", async () => {
    const backing = createMemoryFuseFileSystem();
    await writeFuseFile(backing, '/file', new TextEncoder().encode('unchanged'));
    const mounts = createMountFuseFileSystem([{ path: '/', core: createMemoryFuseFileSystem(), readOnly: false }, { path: '/left', core: backing, readOnly: false }, { path: '/right', core: backing, readOnly: false }]);
    const publish = vi.spyOn(mounts, 'publish');
    const fs = makeFsModule({ adapter: mounts });
    await fs.copyFile('/left/file', '/right/file');
    await expect(fs.copyFile('/left/file', '/right/file', 1)).rejects.toMatchObject({ code: 'EEXIST' });
    expect(publish).not.toHaveBeenCalled();
    expect(await fs.readFile('/right/file', 'utf8')).toBe('unchanged');
  });

  it("uses retained native authority for reads, mutations and metadata", async () => {
    const memory = createMemoryFuseFileSystem();
    await mkdirFusePath(memory, "/work");
    const core = memory;
    expect("readFile" in core).toBe(false);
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
    const memory = createMemoryFuseFileSystem();
    await mkdirFusePath(memory, "/work");
    await writeFuseFile(memory, "/outside", new TextEncoder().encode("outside"));
    await symlinkFusePath(memory, "../outside", "/work/escape");
    const fs = makeFsModule({ adapter: memory, root: "/work" });
    await fs.writeFile("inside", "safe", "utf8");
    await expect(fs.readFile("escape", "utf8")).rejects.toBeDefined();
    await expect(fs.writeFile("../outside", "unsafe", "utf8")).rejects.toBeDefined();
    expect(new TextDecoder().decode(await readFuseFile(memory, "/outside"))).toBe("outside");
  });
  it("preserves the copy failure while retiring all retained resources", async () => {
    const memory = createMemoryFuseFileSystem();
    await writeFuseFile(memory, "/input", new TextEncoder().encode("bytes"));
    const core = memory;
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
    await expect(statFusePath(memory, "/output")).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("streams asynchronous input to the retained destination before requesting more", async () => {
    const memory = createMemoryFuseFileSystem();
    const fs = makeFsModule({ adapter: memory });
    try {
      const chunks = (async function* () {
        yield "first";
        expect(await fs.readFile("/file", "utf8")).toBe("first");
        yield new TextEncoder().encode(" second");
      })();
      await fs.writeFile("/file", chunks);
      expect(await fs.readFile("/file", "utf8")).toBe("first second");
      await fs.appendFile("/file", new Set([" third", " fourth"]));
      expect(await fs.readFile("/file", "utf8")).toBe("first second third fourth");
    } finally { await memory.destroy(); }
  });

  it("rejects oversized source chunks before publishing a copy", async () => {
    const memory = createMemoryFuseFileSystem();
    const fs = makeFsModule({ adapter: memory });
    try {
      await fs.writeFile("/source", "source");
      await fs.writeFile("/target", "original");
      vi.spyOn(memory, "read").mockImplementationOnce(async (_ino, _fh, _offset, size) => new Uint8Array(size + 1));
      await expect(fs.copyFile("/source", "/target")).rejects.toMatchObject({ code: "EIO" });
      expect(await fs.readFile("/target", "utf8")).toBe("original");
    } finally { await memory.destroy(); }
  });

  it("rejects unsupported retry requests and invalid metadata before mutations", async () => {
    const memory = createMemoryFuseFileSystem();
    await writeFuseFile(memory, "/input", new TextEncoder().encode("bytes"));
    const core = memory,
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
    const backend = createMemoryFuseFileSystem();
    await mkdirFusePath(backend, "/work");
    await writeFuseFile(backend, "/work/input", new TextEncoder().encode("inside"));
    await symlinkFusePath(backend, "/work/input", "/work/absolute");
    const memory = createMemoryFuseFileSystem();
    await writeFuseFile(memory, "/input", new TextEncoder().encode("outside"));
    const mounts = createMountFuseFileSystem([{ path: "/", core: memory, readOnly: false }, { path: "/mnt", core: backend, readOnly: false }]);
    expect(await makeFsModule({ adapter: mounts, root: "/mnt/work" }).readFile("absolute", "utf8")).toBe("inside");
    expect(await makeFsModule({ adapter: mounts, root: "/" }).readFile("/mnt/work/absolute", "utf8")).toBe("inside");
  });

  it("copies over a lower overlay file using guarded replacement without changing the lower layer", async () => {
    const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
    await writeFuseFile(lower, "/input", new TextEncoder().encode("new"));
    await writeFuseFile(lower, "/output", new TextEncoder().encode("old"));
    const overlay = createOverlayFuseFileSystem({ lower, upper });
    const fs = makeFsModule({ adapter: overlay });
    await fs.copyFile("/input", "/output");
    expect(await fs.readFile("/output", "utf8")).toBe("new");
    expect(new TextDecoder().decode(await readFuseFile(lower, "/output"))).toBe("old");
    expect(new TextDecoder().decode(await readFuseFile(upper, "/output"))).toBe("new");
  });

  it("preserves destination hardlink aliases when native copy can preserve identity", async () => {
    const memory = createMemoryFuseFileSystem();
    await writeFuseFile(memory, "/input", new TextEncoder().encode("new"));
    await writeFuseFile(memory, "/output", new TextEncoder().encode("old"));
    await linkFusePath(memory, "/output", "/alias");
    const before = await statFusePath(memory, "/output"), fs = makeFsModule({ adapter: memory });
    await fs.copyFile("/input", "/output");
    expect(await fs.readFile("/alias", "utf8")).toBe("new");
    expect((await statFusePath(memory, "/output")).ino).toBe(before.ino);
  });

  it("rejects lower overlay hardlinks before copying rather than splitting their aliases", async () => {
    const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
    await writeFuseFile(lower, "/input", new TextEncoder().encode("new"));
    await writeFuseFile(lower, "/output", new TextEncoder().encode("old"));
    await linkFusePath(lower, "/output", "/alias");
    const overlay = createOverlayFuseFileSystem({ lower, upper }), core = overlay;
    const open = vi.spyOn(core, "open"), publish = vi.spyOn(core, "publish");
    await expect(makeFsModule({ adapter: core }).copyFile("/input", "/output")).rejects.toMatchObject({ code: "ENOTSUP" });
    expect(open).not.toHaveBeenCalled(); expect(publish).not.toHaveBeenCalled();
    expect(await readFuseDirectory(upper, "/")).toEqual([]);
    expect(new TextDecoder().decode(await readFuseFile(lower, "/alias"))).toBe("old");
  });

  it("refuses replacement when destination link count is unknown and identity cannot be preserved", async () => {
    const memory = createMemoryFuseFileSystem();
    await writeFuseFile(memory, "/input", new TextEncoder().encode("new"));
    await writeFuseFile(memory, "/output", new TextEncoder().encode("old"));
    const core = memory, open = vi.spyOn(core, "open"), publish = vi.spyOn(core, "publish");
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
    expect(new TextDecoder().decode(await readFuseFile(memory, "/output"))).toBe("old");
  });

});

it('requires an explicit native filesystem and rejects the removed host adapter option', () => {
  expect(() => makeFsModule({} as never)).toThrow('native FUSE adapter');
  expect(() => makeFsModule({ fs: {} } as never)).toThrow('native FUSE adapter');
});

it('keeps the parent inode while creating a missing confined root', async () => {
  const { createMemoryFuseFileSystem, mkdirFusePath, renameFusePath, resolveFusePath, statFusePath } = await import("@poe-platform/safe-fs/core");
  const core = createMemoryFuseFileSystem();
  await mkdirFusePath(core, '/parent');
  const original = await resolveFusePath(core, '/parent');
  const forget = core.forget;
  let forgotten = 0, swapped = false;
  vi.spyOn(core, 'forget').mockImplementation(async (...args) => {
    if (args[0] === original.ino && ++forgotten === 2) {
      swapped = true;
      await renameFusePath(core, '/parent', '/moved');
      await mkdirFusePath(core, '/parent');
    }
    await forget(...args);
  });
  try {
    const fs = makeFsModule({ adapter: core, root: '/parent/root' });
    await fs.mkdir('nested', { recursive: true });
    expect(swapped).toBe(true);
    await expect(statFusePath(core, '/parent/root')).rejects.toMatchObject({ code: 'ENOENT' });
    expect((await statFusePath(core, '/moved/root/nested')).type).toBe('directory');
  } finally { await original.forget(); await core.destroy(); }
});

it('syncs retained writes when flush is requested and refuses unsupported sync before truncation', async () => {
  const { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } = await import("@poe-platform/safe-fs/core");
  const core = createMemoryFuseFileSystem();
  await writeFuseFile(core, '/file', new TextEncoder().encode('original'));
  const sync = vi.spyOn(core, 'fsync');
  await makeFsModule({ adapter: core }).writeFile('/file', 'synced', { flush: true });
  expect(sync).toHaveBeenCalledOnce();
  delete core.fsync;
  await expect(makeFsModule({ adapter: core }).writeFile('/file', 'bad', { flush: true }))
    .rejects.toMatchObject({ code: 'ENOTSUP' });
  expect(new TextDecoder().decode(await readFuseFile(core, '/file'))).toBe('synced');
});

it('writes iterable chunks incrementally and validates each chunk after opening', async () => {
  const memory = createMemoryFuseFileSystem();
  const fs = makeFsModule({ adapter: memory });
  await fs.writeFile('/file', 'original');
  await Reflect.apply(fs.writeFile, undefined, ['/file', ['ab', 'cd']]);
  expect(await fs.readFile('/file', 'utf8')).toBe('abcd');
  await expect(Reflect.apply(fs.writeFile, undefined, ['/file', ['good', 1]])).rejects.toThrow(TypeError);
  expect(await fs.readFile('/file', 'utf8')).toBe('good');
  await expect(Reflect.apply(fs.appendFile, undefined, ['/file', ['more', 1]])).rejects.toThrow(TypeError);
  expect(await fs.readFile('/file', 'utf8')).toBe('goodmore');
  await expect(Reflect.apply(fs.writeFile, undefined, ['/missing/file', ['good', 1]])).rejects.toMatchObject({ code: 'ENOENT' });
  await memory.destroy();
});

it('preserves native readlink failures while resolving confined paths', async () => {
  const memory = createMemoryFuseFileSystem();
  await mkdirFusePath(memory, '/root');
  await symlinkFusePath(memory, 'file', '/root/link');
  const core = memory;
  const failure = Object.assign(new Error('readlink failed'), { code: 'EIO' });
  const fs = makeFsModule({ adapter: { ...core, readlink: async () => { throw failure; } }, root: '/root' });
  await expect(fs.readFile('link', 'utf8')).rejects.toBe(failure);
  await core.destroy();
});

it('honors readwrite access when reading with r+', async () => {
  const memory = createMemoryFuseFileSystem();
  await writeFuseFile(memory, '/file', new TextEncoder().encode('value'));
  const core = memory;
  const open = vi.spyOn(core, 'open');
  const fs = makeFsModule({ adapter: core });
  expect(await fs.readFile('/file', { encoding: 'utf8', flag: 'r+' })).toBe('value');
  expect(open).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ access: 'readwrite' }));
  await core.destroy();
});
