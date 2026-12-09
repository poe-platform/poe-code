import { expect, it, vi } from "vitest";
import { validatePath, normalizePath, resolvePath } from "../src/contracts/virtual-path.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createDeviceFuseFileSystem } from "../src/fs/devices/index.js";
import { mkdirFusePath, symlinkFusePath } from "../src/fs/fuse-path-mutations.js";
import { openFuseFile, readFuseDirectory, readFuseFile, realpathFusePath, resolveFusePublicationTarget, statFusePath, writeFuseFile } from "../src/fs/fuse-runtime.js";

it("accepts virtual paths beyond the former byte and component ceilings", () => {
  expect(() => validatePath("/".repeat(70_000))).not.toThrow();
  expect(normalizePath("/" + "./".repeat(2050))).toBe("/");
});

it("supports explicit UTF-8 byte and component limits", () => {
  expect(() => validatePath("/é", { maxPathBytes: 3 })).not.toThrow();
  expect(() => validatePath("/é", { maxPathBytes: 2 })).toThrow("ENAMETOOLONG");
  expect(() => validatePath("/a/b", { maxPathComponents: 2 })).not.toThrow();
  expect(() => validatePath("/a/b", { maxPathComponents: 1 })).toThrow("ENAMETOOLONG");
  expect(() => validatePath("/a/b", 1)).toThrow("ENAMETOOLONG");
});

it("allows long memory and device paths by default", async () => {
  const fs = createMemoryFuseFileSystem(), device = createDeviceFuseFileSystem(fs);
  try {
    for (const path of ["/".repeat(70_000), "/" + "./".repeat(2050)]) {
      expect((await statFusePath(fs, path)).type).toBe("directory");
      expect(await realpathFusePath(device, path)).toBe("/");
      expect((await statFusePath(device, path)).type).toBe("directory");
    }
  } finally { await device.destroy(); await fs.destroy(); }
});

it("enforces configured memory path limits even on clean fast paths", async () => {
  const fs = createMemoryFuseFileSystem({ maxPathBytes: 10, maxPathComponents: 2 });
  try {
    await mkdirFusePath(fs, "/a/b", { recursive: true });
    await expect(mkdirFusePath(fs, "/a/b/c")).rejects.toMatchObject({ code: "ENAMETOOLONG" });
    await expect(statFusePath(fs, "/".repeat(11))).rejects.toMatchObject({ code: "ENAMETOOLONG" });
  } finally { await fs.destroy(); }
});

it("resolves memory files beyond 256 real directory components", async () => {
  const fs = createMemoryFuseFileSystem();
  const directory = "/a".repeat(257);
  try {
    await mkdirFusePath(fs, directory, { recursive: true });
    await writeFuseFile(fs, `${directory}/file`, new Uint8Array([42]));
    expect(await readFuseFile(fs, `${directory}/file`)).toEqual(new Uint8Array([42]));
    expect((await statFusePath(fs, directory)).type).toBe("directory");
  } finally { await fs.destroy(); }
});

it("enforces per-operation device traversal limits", async () => {
  const backing = createMemoryFuseFileSystem(), device = createDeviceFuseFileSystem(backing);
  try {
    await expect(statFusePath(device, "/././", { pathLimits: { maxPathComponents: 1 } })).rejects.toMatchObject({ code: "ENAMETOOLONG" });
    await expect(statFusePath(device, "////", { pathLimits: { maxPathBytes: 3 } })).rejects.toMatchObject({ code: "ENAMETOOLONG" });
  } finally { await device.destroy(); await backing.destroy(); }
});

it.each([-1, NaN, 1.5])("rejects invalid path limits %s", value => {
  expect(() => validatePath("/", { maxPathBytes: value })).toThrow(RangeError);
  expect(() => createMemoryFuseFileSystem({ maxPathComponents: value })).toThrow(RangeError);
});

it("native mutations enforce path quotas before creating entries", async () => {
  const fs = createMemoryFuseFileSystem({ maxPathBytes: 3 });
  const mkdir = vi.spyOn(fs, "mkdir"), create = vi.spyOn(fs, "create");
  try {
    await expect(mkdirFusePath(fs, "/long")).rejects.toMatchObject({ code: "ENAMETOOLONG" });
    await expect(openFuseFile(fs, "/long", { flag: "wx" })).rejects.toMatchObject({ code: "ENAMETOOLONG" });
    await expect(writeFuseFile(fs, "/long", new Uint8Array())).rejects.toMatchObject({ code: "ENAMETOOLONG" });
    expect(mkdir).not.toHaveBeenCalled(); expect(create).not.toHaveBeenCalled();
    expect(await readFuseDirectory(fs, "/")).toEqual([]);
  } finally { await fs.destroy(); }
});

it("canonicalization applies cumulative path expansion quotas", async () => {
  const fs = createMemoryFuseFileSystem({ maxPathComponents: 4 });
  try {
    await symlinkFusePath(fs, "a/a/a", "/l");
    await expect(resolveFusePublicationTarget(fs, "/l/missing")).rejects.toMatchObject({ code: "ENAMETOOLONG" });
  } finally { await fs.destroy(); }
});

it("combined relative paths remain normalizable beyond former limits", () => {
  for (const [cwd, relative] of [
    ["/" + Array(1500).fill("a").join("/"), Array(1000).fill("b").join("/")],
    ["/" + "a".repeat(40_000), "b".repeat(30_000)],
  ]) {
    const resolved = resolvePath(cwd!, relative!);
    expect(resolved).toBe(`${cwd}/${relative}`);
    expect(normalizePath(resolved)).toBe(resolved);
  }
});
