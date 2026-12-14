import { afterEach, describe, expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { openRealFuseFileSystem } from "../src/fs/real/index.js";
import { mkdirFusePath, setattrFusePath } from "../src/fs/fuse-path-mutations.js";
import { readFuseDirectory, writeFuseFile } from "../src/fs/fuse-runtime.js";
import { admitDirectoryEntries, directoryEntryLimit } from "../src/fs/directory-admission.js";
import { loadNativeSeekBinding } from "../src/node/native-seek.js";
import { nativeRealBinding } from "./helpers/native-real-binding.js";
import type { FuseFileSystem } from "../src/contracts/fuse.js";
vi.mock("../src/node/native-seek.js", () => ({ loadNativeSeekBinding: vi.fn() }));
const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const opened: FuseFileSystem[] = [];
afterEach(async () => { await Promise.all(opened.splice(0).map(fs => fs.destroy())); vi.restoreAllMocks(); });

async function directory(names: readonly string[]) {
  const binding = nativeRealBinding();
  vi.mocked(loadNativeSeekBinding).mockResolvedValue(binding);
  binding.realReaddir.mockImplementation(async (_fd, offset, maximum) => {
    const entries = names.slice(Number(offset), Number(offset) + maximum).map((name, index) => ({ name: new TextEncoder().encode(name), mode: 0o100644, nextOffset: offset + BigInt(index + 1) }));
    return { errno: 0, entries, eof: offset + BigInt(entries.length) === BigInt(names.length) };
  });
  const fs = await openRealFuseFileSystem("/machine"); opened.push(fs);
  return { fs, binding, read: binding.realReaddir, close: binding.realReleasedir };
}

describe("bounded native directory admission", () => {
  it("memory caps requested pages and preserves native entry order", async () => {
    const fs = createMemoryFuseFileSystem(); opened.push(fs);
    for (const name of ["c", "a", "b"]) await writeFuseFile(fs, "/" + name, new Uint8Array());
    const read = vi.spyOn(fs, "readdir");
    await expect(readFuseDirectory(fs, "/", { maxEntries: 2 })).rejects.toMatchObject({ code: "EFBIG" });
    expect(read).toHaveBeenCalledOnce(); expect(read.mock.calls[0]![3]).toBe(3);
    expect((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name))).toEqual(["c", "a", "b"]);
  });

  it("memory accepts exact limits and zero for an empty directory", async () => {
    const fs = createMemoryFuseFileSystem(); opened.push(fs);
    expect(await readFuseDirectory(fs, "/", { maxEntries: 0 })).toEqual([]);
    await writeFuseFile(fs, "/a", new Uint8Array());
    expect((await readFuseDirectory(fs, "/", { maxEntries: 1 })).map(entry => decode(entry.name))).toEqual(["a"]);
    await expect(readFuseDirectory(fs, "/", { maxEntries: 0 })).rejects.toMatchObject({ code: "EFBIG" });
  });

  for (const adapter of ["memory", "native"] as const) {
    it.each([-1, 1.5, NaN, -Infinity, Number.MAX_SAFE_INTEGER + 1])(`${adapter} rejects invalid maxEntries %s before opening`, async maxEntries => {
      const fs = adapter === "memory" ? createMemoryFuseFileSystem() : (await directory([])).fs;
      if (adapter === "memory") opened.push(fs);
      const open = vi.spyOn(fs, "opendir");
      await expect(readFuseDirectory(fs, "/", { maxEntries })).rejects.toMatchObject({ code: "EINVAL" });
      expect(open).not.toHaveBeenCalled();
    });
    it.each([false, 0, "", null])(`${adapter} preserves cancellation before invalid admission: %s`, async reason => {
      const fs = adapter === "memory" ? createMemoryFuseFileSystem() : (await directory([])).fs;
      if (adapter === "memory") opened.push(fs);
      const open = vi.spyOn(fs, "opendir");
      await expect(readFuseDirectory(fs, "/", { maxEntries: -1, signal: AbortSignal.abort(reason) })).rejects.toBe(reason);
      expect(open).not.toHaveBeenCalled();
    });
  }

  it("native exact capacity requires EOF and closes once", async () => {
    const { fs, read, close } = await directory(["b", "a"]);
    expect((await readFuseDirectory(fs, "/", { maxEntries: 2 })).map(entry => decode(entry.name))).toEqual(["b", "a"]);
    expect(read).toHaveBeenCalledExactlyOnceWith(20, 0n, 3); expect(close).toHaveBeenCalledExactlyOnceWith(20);
  });
  it("native overflow requests only N+1 entries and returns no prefix", async () => {
    const { fs, read, close } = await directory(["a", "b", "c", "d"]);
    await expect(readFuseDirectory(fs, "/", { maxEntries: 2 })).rejects.toMatchObject({ code: "EFBIG" });
    expect(read).toHaveBeenCalledExactlyOnceWith(20, 0n, 3); expect(close).toHaveBeenCalledOnce();
  });
  it.each([[], ["a"]])("native zero limit establishes empty or overflow: %s", async (...names) => {
    const { fs, read, close } = await directory(names);
    const operation = readFuseDirectory(fs, "/", { maxEntries: 0 });
    if (names.length) await expect(operation).rejects.toMatchObject({ code: "EFBIG" });
    else expect(await operation).toEqual([]);
    expect(read).toHaveBeenCalledExactlyOnceWith(20, 0n, 1); expect(close).toHaveBeenCalledOnce();
  });
  it("native unlimited listings grow bounded pages", async () => {
    const { fs, read } = await directory(Array.from({ length: 3000 }, (_, i) => String(i)));
    expect((await readFuseDirectory(fs, "/", { maxEntries: Infinity })).length).toBe(3000);
    const pages = read.mock.calls.map(call => call[2]);
    expect(pages[0]).toBe(128);
    expect(pages.slice(1).every(page => page === 256)).toBe(true);
  });

  it("shared count admission handles omission, zero, exact capacity and overflow", () => {
    expect(directoryEntryLimit({}, "/directory")).toBeUndefined();
    expect(directoryEntryLimit({ maxEntries: 0 }, "/directory")).toBe(0);
    expect(directoryEntryLimit({ maxEntries: Number.MAX_SAFE_INTEGER }, "/directory")).toBe(Number.MAX_SAFE_INTEGER);
    expect(() => admitDirectoryEntries(3, undefined, "/directory")).not.toThrow();
    expect(() => admitDirectoryEntries(0, 0, "/directory")).not.toThrow();
    expect(() => admitDirectoryEntries(2, 2, "/directory")).not.toThrow();
    expect(() => admitDirectoryEntries(3, 2, "/directory")).toThrow(expect.objectContaining({ code: "EFBIG" }));
  });
  it("memory preserves path and permission errors before size rejection", async () => {
    const fs = createMemoryFuseFileSystem(); opened.push(fs);
    await mkdirFusePath(fs, "/private", { mode: 0o700 }); await writeFuseFile(fs, "/private/file", new Uint8Array());
    await setattrFusePath(fs, "/private", { mode: 0 });
    await expect(readFuseDirectory(fs, "/private", { maxEntries: 0 })).rejects.toMatchObject({ code: "EACCES" });
    await expect(readFuseDirectory(fs, "/absent", { maxEntries: 0 })).rejects.toMatchObject({ code: "ENOENT" });
    await writeFuseFile(fs, "/file", new Uint8Array());
    await expect(readFuseDirectory(fs, "/file", { maxEntries: 0 })).rejects.toMatchObject({ code: "ENOTDIR" });
  });
  it("native path lookup failure refuses before opening a directory", async () => {
    const { fs, binding } = await directory([]);
    await expect(readFuseDirectory(fs, "/missing", { maxEntries: 0 })).rejects.toMatchObject({ code: "ENOENT" });
    expect(binding.realOpendir).not.toHaveBeenCalled();
  });
  it("native closes after a malformed directory entry", async () => {
    const { fs, read, close } = await directory([]);
    read.mockResolvedValueOnce({ errno: 0, entries: [{ name: Uint8Array.of(97), mode: 0, nextOffset: 1n }], eof: true });
    await expect(readFuseDirectory(fs, "/", { maxEntries: 1 })).rejects.toMatchObject({ code: "ENOTSUP" });
    expect(close).toHaveBeenCalledOnce();
  });
  it("native rejects an oversized page before inspecting its entries", async () => {
    const { fs, read, close } = await directory([]), inspect = vi.fn(() => { throw new Error("unadmitted entry inspected"); });
    const entry = { get name() { return inspect(); }, mode: 0o100644, nextOffset: 1n };
    read.mockResolvedValueOnce({ errno: 0, entries: [entry, entry], eof: true });
    await expect(readFuseDirectory(fs, "/", { maxEntries: 0 })).rejects.toMatchObject({ code: "EIO" });
    expect(inspect).not.toHaveBeenCalled(); expect(close).toHaveBeenCalledOnce();
  });
  it("native close errno is reported without exposing host paths", async () => {
    const { fs, close } = await directory([]); close.mockResolvedValueOnce({ errno: 13 });
    const result = readFuseDirectory(fs, "/", { maxEntries: 0 });
    await expect(result).rejects.toMatchObject({ code: "EACCES" });
    await expect(result).rejects.not.toHaveProperty("cause");
    await expect(result).rejects.not.toHaveProperty("message", expect.stringContaining("/machine"));
    expect(close).toHaveBeenCalledOnce();
  });
  it("native overflow remains primary over close failure", async () => {
    const { fs, close } = await directory(["a"]); close.mockResolvedValueOnce({ errno: 13 });
    await expect(readFuseDirectory(fs, "/", { maxEntries: 0 })).rejects.toMatchObject({ code: "EFBIG" });
    expect(close).toHaveBeenCalledOnce();
  });
  it.each([undefined, null, false, 0, ""])("native falsey binding rejection remains primary over close failure: %s", async reason => {
    const { fs, read, close } = await directory([]); read.mockRejectedValueOnce(reason); close.mockResolvedValueOnce({ errno: 13 });
    await expect(readFuseDirectory(fs, "/", { maxEntries: 1 })).rejects.toBe(reason);
    expect(read).toHaveBeenCalledOnce(); expect(close).toHaveBeenCalledOnce();
  });
  it.each([false, 0, "", null])("native cancellation after reading remains primary over overflow and close failure: %s", async reason => {
    const { fs, read, close } = await directory(["a"]), controller = new AbortController(), original = read.getMockImplementation()!;
    read.mockImplementationOnce(async (...args) => { const page = await original(...args); controller.abort(reason); return page; });
    close.mockResolvedValueOnce({ errno: 13 });
    await expect(readFuseDirectory(fs, "/", { maxEntries: 0, signal: controller.signal })).rejects.toBe(reason);
    expect(read).toHaveBeenCalledOnce(); expect(close).toHaveBeenCalledOnce();
  });
  it("native closes a directory acquired after cancellation without reading it", async () => {
    const { fs, binding, read, close } = await directory(["a"]), controller = new AbortController();
    const entered = Promise.withResolvers<void>(), acquired = Promise.withResolvers<{ errno: number; fd: number }>();
    binding.realOpendir.mockImplementationOnce(() => { entered.resolve(); return acquired.promise; });
    const rejected = expect(readFuseDirectory(fs, "/", { maxEntries: 1, signal: controller.signal })).rejects.toBe(false);
    await entered.promise; controller.abort(false); acquired.resolve({ errno: 0, fd: 22 });
    await rejected; expect(read).not.toHaveBeenCalled(); expect(close).toHaveBeenCalledExactlyOnceWith(22);
  });
  it("native waits for close settlement before returning entries", async () => {
    const { fs, close } = await directory([]), entered = Promise.withResolvers<void>(), released = Promise.withResolvers<void>();
    close.mockImplementationOnce(async () => { entered.resolve(); await released.promise; return { errno: 0 }; });
    let settled = false;
    const operation = readFuseDirectory(fs, "/", { maxEntries: 0 }).then(entries => { settled = true; return entries; });
    await entered.promise; try { expect(settled).toBe(false); } finally { released.resolve(); }
    expect(await operation).toEqual([]); expect(close).toHaveBeenCalledOnce();
  });
  it.each([false, null, 0, "", NaN])("native cancellation during successful close remains exact: %s", async reason => {
    const { fs, close } = await directory([]), controller = new AbortController();
    close.mockImplementationOnce(async () => { controller.abort(reason); return { errno: 0 }; });
    await expect(readFuseDirectory(fs, "/", { maxEntries: 0, signal: controller.signal })).rejects.toBe(reason);
    expect(close).toHaveBeenCalledOnce();
  });
});
