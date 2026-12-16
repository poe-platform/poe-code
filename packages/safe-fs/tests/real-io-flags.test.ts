import { afterEach, expect, test, vi } from "vitest";
import { openRealFuseFileSystem } from "../src/fs/real/fuse.js";
import { loadNativeSeekBinding } from "../src/node/native-seek.js";
import { nativeRealBinding, nativeRealStat } from "./helpers/native-real-binding.js";
import type { FuseFileSystem } from "../src/contracts/fuse.js";

vi.mock("../src/node/native-seek.js", () => ({ loadNativeSeekBinding: vi.fn() }));
const opened: FuseFileSystem[] = [];
afterEach(async () => { await Promise.all(opened.splice(0).map(fs => fs.destroy())); vi.restoreAllMocks(); });

async function fixture() {
  const stat = nativeRealStat({ mode: 0o100600, ino: 2n, size: 4n });
  const binding = { ...nativeRealBinding(),
    realSetIoFlags: vi.fn(async (_fd: number, _flags: number) => ({ errno: 0 })),
    realAdvise: vi.fn(async (_fd: number, _offset: bigint, _length: bigint) => ({ errno: 0 })),
  };
  binding.realLookup.mockResolvedValue({ errno: 0, fd: 11, stat });
  binding.realGetattr.mockResolvedValue({ errno: 0, stat });
  binding.realOpen.mockResolvedValue({ errno: 0, fd: 22 });
  binding.realRead.mockResolvedValue({ errno: 0, bytes: new TextEncoder().encode("abcd") });
  vi.mocked(loadNativeSeekBinding).mockResolvedValue(binding);
  const fs = await openRealFuseFileSystem("/machine");
  opened.push(fs);
  const entry = await fs.lookup(fs.root, new TextEncoder().encode("file"));
  const fh = await fs.open(entry.ino);
  return { fs, entry, fh, binding };
}

test("native I/O controls and cache advice address the retained descriptor", async () => {
  const { fs, entry, fh, binding } = await fixture();
  await fs.setIoFlags!(entry.ino, fh, new Set(["direct", "noatime", "nonblock", "nocache"]));
  expect(binding.realSetIoFlags).toHaveBeenCalledWith(22, 29);
  expect(await fs.read(entry.ino, fh, 0n, 4)).toEqual(new TextEncoder().encode("abcd"));
  expect(binding.realAdvise).toHaveBeenCalledWith(22, 0n, 4n);
  await fs.release(entry.ino, fh);
  expect(binding.realAdvise).toHaveBeenCalledTimes(2);
  expect(binding.realClose).toHaveBeenCalledWith(22);
});

test("directory and link guards refuse the retained inode before native flag mutation", async () => {
  const { fs, entry, fh, binding } = await fixture();
  await expect(fs.setIoFlags!(entry.ino, fh, new Set(["directory"]))).rejects.toMatchObject({ code: "ENOTDIR" });
  binding.realGetattr.mockResolvedValue({ errno: 0, stat: nativeRealStat({ mode: 0o100600, nlink: 2n }) });
  await expect(fs.setIoFlags!(entry.ino, fh, new Set(["nolinks"]))).rejects.toMatchObject({ code: "EMLINK" });
  expect(binding.realSetIoFlags).not.toHaveBeenCalled();
  await fs.release(entry.ino, fh);
});

test("failed cache advice preserves transferred bytes and still closes the descriptor", async () => {
  const { fs, entry, fh, binding } = await fixture();
  await fs.setIoFlags!(entry.ino, fh, new Set(["nocache"]));
  binding.realAdvise.mockRejectedValue(new Error("cache failure"));
  expect(await fs.read(entry.ino, fh, 0n, 4)).toEqual(new TextEncoder().encode("abcd"));
  await expect(fs.release(entry.ino, fh)).rejects.toThrow("cache failure");
  expect(binding.realClose).toHaveBeenCalledWith(22);
});

test("cache-only open and close advises the entire retained file", async () => {
  const { fs, entry, fh, binding } = await fixture();
  await fs.setIoFlags!(entry.ino, fh, new Set(["nocache"]));
  await fs.release(entry.ino, fh);
  expect(binding.realAdvise).toHaveBeenCalledExactlyOnceWith(22, 0n, 0n);
});
