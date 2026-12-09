import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { FuseFileSystem } from "../src/contracts/fuse.js";
import { linkFusePath } from "../src/fs/fuse-path-mutations.js";
import { openFuseFile, resolveFusePath } from "../src/fs/fuse-runtime.js";
import { openRealFuseFileSystem } from "../src/fs/real/index.js";
import type { NativeRealBinding } from "../src/native/loader.js";
import { loadNativeSeekBinding } from "../src/node/native-seek.js";
import { nativeRealBinding, nativeRealStat } from "./helpers/native-real-binding.js";

vi.mock("../src/node/native-seek.js", () => ({ loadNativeSeekBinding: vi.fn() }));

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const file = nativeRealStat({ mode: 0o100644, ino: 2n, nlink: 2n, size: 6n });

function nativeBinding() {
  return {
    ...nativeRealBinding(),
    realLink: vi.fn<NativeRealBinding["realLink"]>(async () => ({ errno: 0 })),
    realWrite: vi.fn<NativeRealBinding["realWrite"]>(),
  };
}

let binding: ReturnType<typeof nativeBinding>;
let fs: FuseFileSystem;
beforeEach(async () => {
  binding = nativeBinding();
  vi.mocked(loadNativeSeekBinding).mockResolvedValue(binding);
  fs = await openRealFuseFileSystem("/machine");
});
afterEach(async () => { await fs.destroy(); });

it("reads and writes the shared inode of a pre-existing host hardlink", async () => {
  let contents = encoder.encode("shared");
  // The native device/inode pair is the same under both directory entries.
  binding.realLookup.mockImplementation(async (parent, name) => {
    if (parent === 10 && decoder.decode(name) === "alias") return { errno: 0, fd: 11, stat: file };
    if (parent === 20 && decoder.decode(name) === "original") return { errno: 0, fd: 21, stat: file };
    return { errno: 2 };
  });
  binding.realGetattr.mockImplementation(async fd => ({ errno: 0, stat: fd === 10 || fd === 20 ? nativeRealStat() : file }));
  binding.realOpen.mockImplementation(async fd => ({ errno: 0, fd: fd + 1 }));
  binding.realRead.mockImplementation(async (fd, offset, size) => {
    expect([12, 22]).toContain(fd);
    return { errno: 0, bytes: contents.slice(Number(offset), Number(offset) + size) };
  });
  binding.realWrite.mockImplementation(async (fd, offset, bytes) => {
    expect([fd, offset]).toEqual([12, 0n]);
    contents = new Uint8Array(bytes);
    return { errno: 0, count: bytes.length };
  });
  const alias = await resolveFusePath(fs, "/alias");
  expect(alias.attr).toMatchObject({ ino: file.ino, nlink: 2n });
  const handle = await fs.open(alias.ino, { access: "readwrite" });
  expect(decoder.decode(await fs.read(alias.ino, handle, 0n, 6))).toBe("shared");
  expect(await fs.write!(alias.ino, handle, 0n, encoder.encode("edited"))).toBe(6);
  binding.realRoot.mockResolvedValueOnce({ errno: 0, fd: 20, stat: nativeRealStat({ ino: 3n }) });
  const otherRoot = await openRealFuseFileSystem("/other");
  try {
    const original = await resolveFusePath(otherRoot, "/original");
    expect(original.attr).toMatchObject({ dev: alias.attr.dev, ino: alias.attr.ino, nlink: 2n });
    const reader = await otherRoot.open(original.ino);
    expect(decoder.decode(await otherRoot.read(original.ino, reader, 0n, 6))).toBe("edited");
    await otherRoot.release(original.ino, reader);
    await original.forget();
  } finally { await otherRoot.destroy(); }
  await fs.release(alias.ino, handle);
  await alias.forget();
});

it("resolves absolute symlink targets from the retained root before opening", async () => {
  for (const flag of ["r", "w"] as const) {
    binding.realLookup.mockResolvedValueOnce({
      errno: 0, fd: 11, stat: nativeRealStat({ mode: 0o120777, ino: 2n }), bytes: encoder.encode("/other/file"),
    });
    await expect(openFuseFile(fs, "/alias", { flag })).rejects.toMatchObject({ code: "ENOENT" });
    expect(binding.realLookup).toHaveBeenLastCalledWith(10, encoder.encode("other"));
  }
  expect(binding.realOpen).not.toHaveBeenCalled();
});

it("links only a supported source found below the retained root", async () => {
  if (process.platform === "darwin") {
    await expect(linkFusePath(fs, "/file", "/alias")).rejects.toMatchObject({ code: "ENOTSUP" });
    expect(binding.realLink).not.toHaveBeenCalled();
    return;
  }
  for (const source of ["/other/file", "../../other/file"]) {
    await expect(linkFusePath(fs, source, "/alias")).rejects.toMatchObject({ code: "ENOENT" });
    expect(binding.realLookup).toHaveBeenLastCalledWith(10, encoder.encode("other"));
  }
  expect(binding.realLink).not.toHaveBeenCalled();
  binding.realLookup.mockResolvedValueOnce({ errno: 0, fd: 11, stat: file });
  binding.realGetattr.mockImplementation(async fd => ({ errno: 0, stat: fd === 10 ? nativeRealStat() : file }));
  await linkFusePath(fs, "/file", "/alias");
  expect(binding.realLink).toHaveBeenCalledExactlyOnceWith(11, 10, encoder.encode("alias"));
});

it.each(["read", "write"] as const)("keeps the retained inode for %s when the parent name changes during open", async access => {
  let directory = 11;
  const contents = new Map([[21, "original"], [22, "separate"]]);
  binding.realLookup.mockImplementation(async (parent, name) => {
    if (parent === 10 && decoder.decode(name) === "sub") {
      return { errno: 0, fd: directory, stat: nativeRealStat({ ino: BigInt(directory) }) };
    }
    if ((parent === 11 || parent === 12) && decoder.decode(name) === "file") {
      return { errno: 0, fd: parent + 10, stat: { ...file, ino: BigInt(parent + 10) } };
    }
    return { errno: 2 };
  });
  binding.realOpen.mockImplementation(async fd => {
    directory = 12;
    expect(fd).toBe(21);
    return { errno: 0, fd: fd + 10 };
  });
  binding.realRead.mockImplementation(async fd => ({ errno: 0, bytes: encoder.encode(contents.get(fd - 10)!) }));
  binding.realWrite.mockImplementation(async (fd, _offset, bytes) => {
    contents.set(fd - 10, decoder.decode(bytes));
    return { errno: 0, count: bytes.length };
  });
  const original = await resolveFusePath(fs, "/sub/file");
  const handle = await fs.open(original.ino, { access });
  if (access === "read") {
    expect(decoder.decode(await fs.read(original.ino, handle, 0n, 8))).toBe("original");
  } else {
    expect(await fs.write!(original.ino, handle, 0n, encoder.encode("changed!"))).toBe(8);
    expect(contents.get(21)).toBe("changed!");
  }
  const now = await resolveFusePath(fs, "/sub/file");
  expect(await fs.sameInode!(original.ino, now.ino)).toBe(false);
  expect(contents.get(22)).toBe("separate");
  await now.forget();
  await fs.release(original.ino, handle);
  await original.forget();
});
