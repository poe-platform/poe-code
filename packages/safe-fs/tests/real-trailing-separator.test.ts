import { constants } from "node:fs";
import { constants as os } from "node:os";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { FuseFileSystem } from "../src/contracts/fuse.js";
import { mkdirFusePath, symlinkFusePath } from "../src/fs/fuse-path-mutations.js";
import { readFuseFile, writeFuseFile } from "../src/fs/fuse-runtime.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { openRealFuseFileSystem } from "../src/fs/real/index.js";
import { createNodeFsBridge } from "../src/node/filesystem.js";
import { loadNativeSeekBinding } from "../src/node/native-seek.js";
import { nativeRealBinding, nativeRealStat } from "./helpers/native-real-binding.js";

vi.mock("../src/node/native-seek.js", () => ({ loadNativeSeekBinding: vi.fn() }));

const bytes = Uint8Array.of(1);
let fs: FuseFileSystem;

beforeEach(async () => {
  fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/dir/deep", { recursive: true });
  await writeFuseFile(fs, "/file", bytes);
  await writeFuseFile(fs, "/dir/file", bytes);
  await writeFuseFile(fs, "/source", Uint8Array.of(9));
  await symlinkFusePath(fs, "file", "/link");
  await symlinkFusePath(fs, "dir/deep", "/dirlink");
  await symlinkFusePath(fs, "loop", "/loop");
  await symlinkFusePath(fs, "absent", "/dangling");
});

afterEach(async () => { await fs.destroy(); });

const operations = [
  ...(["w", "wx", "a", "ax"] as const).map(flag => ({
    name: `writeFile ${flag}`, run: (path: string) => writeFuseFile(fs, path, Uint8Array.of(2), { flag }),
  })),
  { name: "appendFile", run: (path: string) => createNodeFsBridge(fs).appendFile(path, Uint8Array.of(2)) },
  { name: "stream write", run: (path: string) => writeFuseFile(fs, path, (async function* () { yield Uint8Array.of(2); })()) },
  ...[0, constants.COPYFILE_EXCL].map(mode => ({
    name: `copyFile mode=${mode}`, run: (path: string) => createNodeFsBridge(fs).copyFile("/source", path, mode),
  })),
];

it.each(operations)("$name requires directory traversal before opening the destination", async ({ run }) => {
  const create = vi.spyOn(fs, "create");
  const write = vi.spyOn(fs, "write");
  const append = vi.spyOn(fs, "append");
  const resize = vi.spyOn(fs, "setattr");
  for (const path of ["/file/", "/file//", "/link/", "/dirlink/../file/", "/file/.", "/file/..", "/file/../new/", "/file//child/"]) {
    await expect(run(path), path).rejects.toMatchObject({ code: "ENOTDIR" });
  }
  await expect(run("/absent/")).rejects.toMatchObject({ code: "ENOENT" });
  await expect(run("/loop/")).rejects.toMatchObject({ code: "ELOOP" });
  expect(create).not.toHaveBeenCalled();
  expect(write).not.toHaveBeenCalled();
  expect(append).not.toHaveBeenCalled();
  expect(resize).not.toHaveBeenCalled();
  expect(await readFuseFile(fs, "/file")).toEqual(bytes);
  expect(await readFuseFile(fs, "/dir/file")).toEqual(bytes);
});

it.each([false, true])("mkdir recursive=%s preserves directory operand semantics", async recursive => {
  for (const path of ["/file/", "/file//", "/link/", "/dirlink/../file/"]) {
    await expect(mkdirFusePath(fs, path, { recursive }), path).rejects.toMatchObject({ code: recursive ? "ENOTDIR" : "EEXIST" });
  }
  for (const path of ["/file/.", "/file/..", "/file/../new/", "/file//child/", "/loop/child/"]) {
    await expect(mkdirFusePath(fs, path, { recursive }), path).rejects.toMatchObject({ code: path.startsWith("/loop") ? "ELOOP" : "ENOTDIR" });
  }
  await mkdirFusePath(fs, "/created/", { recursive });
  expect((await createNodeFsBridge(fs).stat("/created/")).isDirectory()).toBe(true);
  expect(await readFuseFile(fs, "/file")).toEqual(bytes);
  expect(await readFuseFile(fs, "/dir/file")).toEqual(bytes);
});

it.each(["EISDIR", "ENOTDIR", "EEXIST", "EACCES"] as const)("propagates native %s at the retained operation", async code => {
  const errno = os.errno[code];
  const binding = { ...nativeRealBinding(), realMkdir: vi.fn(async () => ({ errno })) };
  binding.realLookup.mockResolvedValue({ errno: 0, fd: 11, stat: nativeRealStat({ ino: 2n, mode: 0o100644 }) });
  binding.realOpen.mockResolvedValue({ errno });
  vi.mocked(loadNativeSeekBinding).mockResolvedValue(binding);
  const real = await openRealFuseFileSystem("/machine");
  try {
    await expect(writeFuseFile(real, "/file/", bytes)).rejects.toMatchObject({ code: "ENOTDIR" });
    expect(binding.realOpen).not.toHaveBeenCalled();
    await expect(writeFuseFile(real, "/file", bytes)).rejects.toMatchObject({ code });
    expect(binding.realOpen).toHaveBeenCalledExactlyOnceWith(11, 1);
    await expect(mkdirFusePath(real, "/new/")).rejects.toMatchObject({ code });
    expect(binding.realMkdir).toHaveBeenCalledExactlyOnceWith(10, new TextEncoder().encode("new"), 0o777);
  } finally { await real.destroy(); }
});

const copyDestinations = [
  { path: "/file/", code: "ENOTDIR" },
  { path: "/file//", code: "ENOTDIR" },
  { path: "/file/.", code: "ENOTDIR" },
  { path: "/file/../new/", code: "ENOTDIR" },
  { path: "/absent/", code: "ENOENT" },
  { path: "/dir/", code: "EISDIR" },
  { path: "/", code: "EISDIR" },
  { path: "/link/", code: "ENOTDIR" },
  { path: "/dirlink/", code: "EISDIR" },
  { path: "/dangling/", code: "ENOENT" },
  { path: "/loop/", code: "ELOOP" },
];

for (const mode of [0, constants.COPYFILE_EXCL]) {
  it(`copyFile mode=${mode} leaves memory destinations intact and releases the source`, async () => {
    const bridge = createNodeFsBridge(fs);
    const open = vi.spyOn(fs, "open");
    const release = vi.spyOn(fs, "release");
    const create = vi.spyOn(fs, "create");
    const write = vi.spyOn(fs, "write");
    const resize = vi.spyOn(fs, "setattr");
    for (const { path, code } of copyDestinations) {
      await expect(bridge.copyFile("/source", path, mode), path).rejects.toMatchObject({ code, syscall: "copyFile", path: "/source", dest: path });
    }
    expect(open).toHaveBeenCalled();
    expect(release).toHaveBeenCalledTimes(open.mock.calls.length);
    for (const [index, [ino]] of open.mock.calls.entries()) {
      const fh = await open.mock.results[index]!.value;
      expect(release.mock.calls[index]![0]).toBe(ino);
      expect(release.mock.calls[index]![1]).toBe(fh);
    }
    expect(create).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
    expect(resize).not.toHaveBeenCalled();
    expect(await bridge.readFile("/source")).toEqual(Buffer.from([9]));
    expect(await bridge.readFile("/file")).toEqual(Buffer.from(bytes));
    expect(await bridge.readFile("/dir/file")).toEqual(Buffer.from(bytes));
    await expect(bridge.stat("/absent")).rejects.toMatchObject({ code: "ENOENT" });
  });

  it.each(copyDestinations)(`copyFile mode=${mode} resolves real destination $path and closes retained descriptors`, async ({ path, code }) => {
    const binding = nativeRealBinding();
    const entries = new Map([
      ["source", nativeRealStat({ ino: 2n, mode: 0o100644 })],
      ["file", nativeRealStat({ ino: 3n, mode: 0o100644 })],
      ["dir", nativeRealStat({ ino: 4n })],
      ["deep", nativeRealStat({ ino: 5n })],
      ["link", nativeRealStat({ ino: 6n, mode: 0o120777 })],
      ["dirlink", nativeRealStat({ ino: 7n, mode: 0o120777 })],
      ["dangling", nativeRealStat({ ino: 8n, mode: 0o120777 })],
      ["loop", nativeRealStat({ ino: 9n, mode: 0o120777 })],
    ]);
    const targets = new Map([[6n, "file"], [7n, "dir/deep"], [8n, "absent"], [9n, "loop"]]);
    const descriptors = new Map([[10, nativeRealStat()]]);
    let nextFd = 11;
    binding.realLookup.mockImplementation(async (_parent, name) => {
      const stat = entries.get(new TextDecoder().decode(name));
      if (!stat) return { errno: os.errno.ENOENT };
      const fd = nextFd++;
      descriptors.set(fd, stat);
      return { errno: 0, fd, stat };
    });
    binding.realGetattr.mockImplementation(async fd => ({ errno: 0, stat: descriptors.get(fd)! }));
    binding.realReadlink.mockImplementation(async fd => ({ errno: 0, bytes: new TextEncoder().encode(targets.get(descriptors.get(fd)!.ino)!) }));
    binding.realOpen.mockImplementation(async fd => {
      const opened = nextFd++;
      descriptors.set(opened, descriptors.get(fd)!);
      return { errno: 0, fd: opened };
    });
    vi.mocked(loadNativeSeekBinding).mockResolvedValue(binding);
    const real = await openRealFuseFileSystem("/machine");
    const create = vi.spyOn(real, "create");
    const write = vi.spyOn(real, "write");
    const resize = vi.spyOn(real, "setattr");
    try {
      await expect(createNodeFsBridge(real).copyFile("/source", path, mode)).rejects.toMatchObject({ code, syscall: "copyFile", path: "/source", dest: path });
      for (const [fd, access] of binding.realOpen.mock.calls) {
        expect(descriptors.get(fd)).toEqual(entries.get("source"));
        expect(access).toBe(0);
      }
      expect(binding.realRead).not.toHaveBeenCalled();
      expect(create).not.toHaveBeenCalled();
      expect(write).not.toHaveBeenCalled();
      expect(resize).not.toHaveBeenCalled();
      expect(binding.realClose.mock.calls.map(([fd]) => fd).sort((a, b) => a - b)).toEqual([...descriptors.keys()].filter(fd => fd !== 10));
    } finally { await real.destroy(); }
    expect(binding.realClose.mock.calls.map(([fd]) => fd).sort((a, b) => a - b)).toEqual([...descriptors.keys()]);
  });
}
