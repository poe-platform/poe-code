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
