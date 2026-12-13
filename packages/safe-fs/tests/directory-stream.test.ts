import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { openRealFuseFileSystem } from "../src/fs/real/index.js";
import { createQuotaFuseFileSystem } from "../src/fs/quota/index.js";
import { createReadOnlyFuseFileSystem } from "../src/fs/readonly/index.js";
import { mkdirFusePath, setattrFusePath } from "../src/fs/fuse-path-mutations.js";
import { iterateFuseDirectory, readFuseDirectory, writeFuseFile } from "../src/fs/fuse-runtime.js";
import { loadNativeSeekBinding } from "../src/node/native-seek.js";
import { nativeRealBinding } from "./helpers/native-real-binding.js";
vi.mock("../src/node/native-seek.js", () => ({ loadNativeSeekBinding: vi.fn() }));
const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

it("memory directory streams acquire bounded pages lazily and close on early return", async () => {
  const fs = createMemoryFuseFileSystem();
  for (const name of ["z", "a", "m"]) await writeFuseFile(fs, "/" + name, new Uint8Array());
  const read = vi.spyOn(fs, "readdir"), close = vi.spyOn(fs, "releasedir");
  try {
    const iterator = iterateFuseDirectory(fs, "/", { maxEntries: 1 });
    expect(read).not.toHaveBeenCalled();
    expect(decode((await iterator.next()).value!.name)).toBe("z");
    expect(read).toHaveBeenCalledOnce();
    expect(read.mock.calls[0]![3]).toBe(2);
    await iterator.return(undefined);
    expect(read).toHaveBeenCalledOnce();
    expect(close).toHaveBeenCalledOnce();
    expect((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name))).toEqual(["z", "a", "m"]);
  } finally { await fs.destroy(); }
});

it("memory streams reject changed directories and preserve cancellation and permissions", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/dir");
  await writeFuseFile(fs, "/dir/a", new Uint8Array());
  try {
    const directory = await fs.lookup(fs.root, new TextEncoder().encode("dir"));
    const dh = await fs.opendir(directory.ino);
    try {
      const first = await fs.readdir(directory.ino, dh, 0n, 1);
      await writeFuseFile(fs, "/dir/b", new Uint8Array());
      await expect(fs.readdir(directory.ino, dh, first.entries[0]!.nextOffset, 1)).rejects.toMatchObject({ code: "EAGAIN" });
    } finally { await fs.releasedir(directory.ino, dh); await fs.forget(directory.ino, 1); }
    await expect(iterateFuseDirectory(fs, "/missing", { signal: AbortSignal.abort(false) }).next()).rejects.toBe(false);
    await setattrFusePath(fs, "/dir", { mode: 0 });
    await expect(iterateFuseDirectory(fs, "/dir").next()).rejects.toMatchObject({ code: "EACCES" });
  } finally { await fs.destroy(); }
});

it.each([
  { eof: true, count: 1, complete: true },
  { eof: false, count: 1, complete: false },
  { eof: true, count: 2, complete: false },
])("directory cancellation after yielding an entry respects completion: %j", async ({ eof, count, complete }) => {
  const core = createMemoryFuseFileSystem();
  await mkdirFusePath(core, "/dir");
  const controller = new AbortController(), reason = new Error("stop listing");
  const read = vi.fn(async () => ({
    entries: Array.from({ length: count }, (_, index) => ({
      name: Uint8Array.of(97 + index), type: "file" as const, nextOffset: BigInt(index + 1),
    })),
    eof,
  }));
  const close = vi.spyOn(core, "releasedir"), forget = vi.spyOn(core, "forget");
  const fs = { ...core, readdir: read };
  try {
    const stream = iterateFuseDirectory(fs, "/dir", { signal: controller.signal });
    expect(decode((await stream.next()).value!.name)).toBe("a");
    controller.abort(reason);
    if (complete) expect((await stream.next()).done).toBe(true);
    else await expect(stream.next()).rejects.toBe(reason);
    expect((await stream.next()).done).toBe(true);
    expect(read).toHaveBeenCalledOnce();
    expect(close).toHaveBeenCalledOnce();
    expect(forget).toHaveBeenCalledOnce();
  } finally { await core.destroy(); }
});

it("readonly uses bounded native pages and retires the backing directory", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/file", new Uint8Array());
  const read = vi.spyOn(fs, "readdir"), close = vi.spyOn(fs, "releasedir"), view = createReadOnlyFuseFileSystem(fs);
  try {
    for await (const entry of iterateFuseDirectory(view, "/")) { expect(decode(entry.name)).toBe("file"); break; }
    expect(read).toHaveBeenCalledOnce(); expect(close).toHaveBeenCalledOnce();
    expect(read.mock.calls[0]![3]).toBe(128);
  } finally { await view.destroy(); await fs.destroy(); }
});

it("native streams read one bounded page and close on early return", async () => {
  const binding = nativeRealBinding();
  vi.mocked(loadNativeSeekBinding).mockResolvedValue(binding);
  binding.realReaddir.mockResolvedValue({ errno: 0, entries: [{ name: Uint8Array.of(97), mode: 0o100644, nextOffset: 1n }], eof: false });
  const fs = await openRealFuseFileSystem("/machine");
  try {
    for await (const entry of iterateFuseDirectory(fs, "/")) { expect(decode(entry.name)).toBe("a"); break; }
    expect(binding.realOpendir).toHaveBeenCalledWith(10);
    expect(binding.realReaddir).toHaveBeenCalledExactlyOnceWith(20, 0n, 128);
    expect(binding.realReleasedir).toHaveBeenCalledExactlyOnceWith(20);
  } finally { await fs.destroy(); }
});

it("native streams close on read failure and cancellation during opening", async () => {
  const binding = nativeRealBinding();
  vi.mocked(loadNativeSeekBinding).mockResolvedValue(binding);
  const fs = await openRealFuseFileSystem("/machine");
  try {
    binding.realReaddir.mockResolvedValueOnce({ errno: 5 });
    await expect(iterateFuseDirectory(fs, "/").next()).rejects.toMatchObject({ code: "EIO" });
    expect(binding.realReleasedir).toHaveBeenCalledOnce();
    binding.realReaddir.mockClear(); binding.realReleasedir.mockClear();
    const controller = new AbortController();
    binding.realOpendir.mockImplementationOnce(async () => { controller.abort("cancel"); return { errno: 0, fd: 21 }; });
    await expect(iterateFuseDirectory(fs, "/", { signal: controller.signal }).next()).rejects.toBe("cancel");
    expect(binding.realReaddir).not.toHaveBeenCalled();
    expect(binding.realReleasedir).toHaveBeenCalledExactlyOnceWith(21);
  } finally { await fs.destroy(); }
});

it("quota and readonly retire backing directories on early exit", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/a", new Uint8Array());
  const close = vi.spyOn(fs, "releasedir"), quota = createQuotaFuseFileSystem(fs, { maxBytes: 10 }), view = createReadOnlyFuseFileSystem(quota);
  try {
    for await (const entry of iterateFuseDirectory(view, "/")) { expect(decode(entry.name)).toBe("a"); break; }
    expect(close).toHaveBeenCalledOnce();
  } finally { await view.destroy(); await quota.destroy(); await fs.destroy(); }
});

it("native EOF closes and primary read failures survive cleanup failure", async () => {
  const binding = nativeRealBinding();
  vi.mocked(loadNativeSeekBinding).mockResolvedValue(binding);
  const fs = await openRealFuseFileSystem("/machine");
  try {
    expect(await readFuseDirectory(fs, "/")).toEqual([]);
    expect(binding.realReleasedir).toHaveBeenCalledOnce();
    binding.realReleasedir.mockClear();
    binding.realReaddir.mockResolvedValueOnce({ errno: 5 }); binding.realReleasedir.mockResolvedValueOnce({ errno: 13 });
    await expect(readFuseDirectory(fs, "/")).rejects.toMatchObject({ code: "EIO" });
    expect(binding.realReleasedir).toHaveBeenCalledOnce();
  } finally { await fs.destroy(); }
});
