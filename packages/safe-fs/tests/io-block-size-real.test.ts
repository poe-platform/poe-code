import { afterEach, expect, it, vi } from "vitest";
import { openRealFuseFileSystem } from "../src/fs/real/fuse.js";
import { loadNativeSeekBinding } from "../src/node/native-seek.js";
import { nativeRealBinding, nativeRealStat } from "./helpers/native-real-binding.js";
import type { FuseFileSystem } from "../src/contracts/fuse.js";

vi.mock("../src/node/native-seek.js", () => ({ loadNativeSeekBinding: vi.fn() }));
const opened: FuseFileSystem[] = [];
afterEach(async () => { await Promise.all(opened.splice(0).map(fs => fs.destroy())); vi.restoreAllMocks(); });

it.each([1n, 4096n, 65536n, 9007199254740991n, 9007199254740993n])(
  "native FUSE preserves exact preferred I/O size %s", async ioBlockSize => {
    for (const [type, mode] of [["file", 0o100644], ["directory", 0o040755], ["symlink", 0o120777]] as const) {
      const binding = nativeRealBinding();
      const root = nativeRealStat({ ioBlockSize });
      const child = nativeRealStat({ ino: 2n, mode, size: 4n, ioBlockSize });
      binding.realRoot.mockResolvedValue({ errno: 0, fd: 10, stat: root });
      binding.realLookup.mockResolvedValue({ errno: 0, fd: 11, stat: child });
      binding.realGetattr.mockImplementation(async fd => ({ errno: 0, stat: fd === 10 ? root : child }));
      vi.mocked(loadNativeSeekBinding).mockResolvedValue(binding);
      const fs = await openRealFuseFileSystem("/root"); opened.push(fs);
      const entry = await fs.lookup(fs.root, new TextEncoder().encode("entry"));
      expect(entry.attr.type).toBe(type);
      for (const metadata of [await fs.getattr(fs.root), entry.attr, await fs.getattr(entry.ino)]) {
        expect(metadata.ioBlockSize).toBe(ioBlockSize);
        expect(metadata.preferredIoBlockSize).toBe(ioBlockSize);
      }
      await fs.forget(entry.ino, 1);
    }
  },
);

it("omits preferred I/O sizes when the native ABI does not report them", async () => {
  const binding = nativeRealBinding();
  vi.mocked(loadNativeSeekBinding).mockResolvedValue(binding);
  const fs = await openRealFuseFileSystem("/root"); opened.push(fs);
  const metadata = await fs.getattr(fs.root);
  expect(Object.hasOwn(metadata, "ioBlockSize")).toBe(false);
  expect(Object.hasOwn(metadata, "preferredIoBlockSize")).toBe(false);
  expect(metadata.size).toBe(0n);
});

it.each([null, "4096", false, 0n, -1n, 0, 4096, 0.5, NaN, Infinity])(
  "rejects malformed native I/O size %s and closes the acquired root", async invalid => {
    const binding = nativeRealBinding();
    binding.realRoot.mockResolvedValue({
      errno: 0, fd: 10, stat: nativeRealStat({ ioBlockSize: invalid as unknown as bigint }),
    });
    vi.mocked(loadNativeSeekBinding).mockResolvedValue(binding);
    await expect(openRealFuseFileSystem("/root")).rejects.toMatchObject({ code: "EIO" });
    expect(binding.realClose).toHaveBeenCalledExactlyOnceWith(10);
  },
);

it("rejects malformed metadata from lookup and getattr without leaking an acquired inode", async () => {
  const binding = nativeRealBinding();
  vi.mocked(loadNativeSeekBinding).mockResolvedValue(binding);
  const fs = await openRealFuseFileSystem("/root"); opened.push(fs);
  const invalid = nativeRealStat({ ino: 2n, mode: 0o100644, ioBlockSize: 0n });
  binding.realLookup.mockResolvedValue({ errno: 0, fd: 11, stat: invalid });
  await expect(fs.lookup(fs.root, new TextEncoder().encode("file"))).rejects.toMatchObject({ code: "EIO" });
  expect(binding.realClose).toHaveBeenCalledExactlyOnceWith(11);
  binding.realGetattr.mockResolvedValue({ errno: 0, stat: invalid });
  await expect(fs.getattr(fs.root)).rejects.toMatchObject({ code: "EIO" });
});
