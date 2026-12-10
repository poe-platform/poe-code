import { describe, expect, it, onTestFinished, vi } from "vitest";
import {
  collectBytes, compareFuseInodes, createMemoryFuseFileSystem, createMountFuseFileSystem,
  createNodeFsBridge, createOverlayFuseFileSystem, createReadOnlyFuseFileSystem, createS3FuseFileSystem,
  FsError, linkFusePath, mkdirFusePath, MockS3Client, openRealFuseFileSystem, readFuseDirectory,
  readFuseFile, readFuseFileStream, renameFusePath, resolveFusePath, rmdirFusePath, statFusePath,
  toByteSource, writeFuseFile, type FuseFileSystem
} from "@poe-code/safe-fs";
import { loadNativeSeekBinding } from "../src/node/native-seek.js";
import { nativeRealBinding, nativeRealStat } from "./helpers/native-real-binding.js";

vi.mock("../src/node/native-seek.js", () => ({ loadNativeSeekBinding: vi.fn() }));

function own(fs: FuseFileSystem) {
  onTestFinished(() => fs.destroy());
  return fs;
}

const adapters = [
  { name: "memory", create: () => createMemoryFuseFileSystem(), seekable: true, guardedOverlayCreate: true },
  { name: "S3", create: () => createS3FuseFileSystem({
    transport: new MockS3Client({ buckets: ["test"] }), bucket: "test", allowNonAtomicRename: true,
  }), seekable: false, guardedOverlayCreate: false },
  { name: "mount", create: () => createMountFuseFileSystem([
    { path: "/", core: own(createMemoryFuseFileSystem()), readOnly: false },
  ]), seekable: true, guardedOverlayCreate: true },
  { name: "overlay", create: () => createOverlayFuseFileSystem({
    lower: own(createMemoryFuseFileSystem()), upper: own(createMemoryFuseFileSystem()),
  }), seekable: true, guardedOverlayCreate: false },
];

describe.each(adapters)("shared FUSE contract: $name", ({ create, seekable, guardedOverlayCreate }) => {
  it("preserves binary bytes through exclusive creation, append, copy and rename", async () => {
    const fs = own(create());
    const bytes = Uint8Array.of(0, 255, 128, 10);
    await mkdirFusePath(fs, "/dir");
    await writeFuseFile(fs, "/dir/data", bytes, { flag: "wx" });
    bytes.fill(9);
    expect(await readFuseFile(fs, "/dir/data")).toEqual(Uint8Array.of(0, 255, 128, 10));
    await expect(writeFuseFile(fs, "/dir/data", bytes, { flag: "wx" })).rejects.toMatchObject({ code: "EEXIST" });
    await writeFuseFile(fs, "/dir/data", Uint8Array.of(7), { flag: "a" });
    await createNodeFsBridge(fs).copyFile("/dir/data", "/dir/copy");
    await renameFusePath(fs, "/dir/copy", "/dir/moved");
    expect(await readFuseFile(fs, "/dir/moved")).toEqual(Uint8Array.of(0, 255, 128, 10, 7));
    await writeFuseFile(fs, "/dir/moved", Uint8Array.of(8));
    expect(await readFuseFile(fs, "/dir/data")).toEqual(Uint8Array.of(0, 255, 128, 10, 7));
    const entries = await readFuseDirectory(fs, "/dir");
    expect(entries.map(entry => new TextDecoder().decode(entry.name)).sort()).toEqual(["data", "moved"]);
    await expect(readFuseFile(fs, "/dir/data", { maxBytes: 4 })).rejects.toMatchObject({ code: "EFBIG" });
  });

  it("returns the shared missing-entry error", async () => {
    const fs = own(create());
    const failure = await readFuseFile(fs, "/missing").catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(FsError);
    expect(failure).toMatchObject({ code: "ENOENT" });
  });

  it("preserves the cancellation reason and publishes no entry", async () => {
    const fs = own(create());
    const signal = AbortSignal.abort(new Error("cancelled"));
    await expect(writeFuseFile(fs, "/cancelled", Uint8Array.of(1), { signal })).rejects.toBe(signal.reason);
    await expect(statFusePath(fs, "/cancelled")).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("enforces append authority through read-only, mount and overlay views", async () => {
    const backing = own(create());
    const lower = own(createMemoryFuseFileSystem());
    const readonly = own(createReadOnlyFuseFileSystem(backing));
    const readonlyMount = own(createMountFuseFileSystem([{ path: "/", core: readonly, readOnly: false }]));
    const readonlyOverlay = own(createOverlayFuseFileSystem({ upper: readonly, lower }));
    await writeFuseFile(backing, "/existing", Uint8Array.of(1, 2));
    for (const view of [readonly, readonlyMount, readonlyOverlay]) {
      for (const path of ["/existing", "/missing"]) {
        const code = view === readonlyOverlay && path === "/missing" && !guardedOverlayCreate ? "ENOTSUP" : "EROFS";
        await expect(writeFuseFile(view, path, Uint8Array.of(3), { flag: "a" })).rejects.toMatchObject({ code });
      }
    }
    expect(await readFuseFile(backing, "/existing")).toEqual(Uint8Array.of(1, 2));
    await expect(statFusePath(backing, "/missing")).rejects.toMatchObject({ code: "ENOENT" });
    const mount = own(createMountFuseFileSystem([{ path: "/", core: backing, readOnly: false }]));
    const overlay = own(createOverlayFuseFileSystem({ upper: backing, lower }));
    await writeFuseFile(mount, "/existing", Uint8Array.of(3), { flag: "a" });
    await writeFuseFile(overlay, "/existing", Uint8Array.of(4), { flag: "a" });
    const creating = writeFuseFile(overlay, "/missing", Uint8Array.of(5), { flag: "a" });
    if (guardedOverlayCreate) {
      await creating;
      expect(await readFuseFile(backing, "/missing")).toEqual(Uint8Array.of(5));
    } else {
      await expect(creating).rejects.toMatchObject({ code: "ENOTSUP" });
      await expect(statFusePath(backing, "/missing")).rejects.toMatchObject({ code: "ENOENT" });
    }
    expect(await readFuseFile(backing, "/existing")).toEqual(Uint8Array.of(1, 2, 3, 4));
  });

  it("retains bytes from a reused source buffer and bounds streamed reads", async () => {
    const fs = own(create());
    const fragment = Buffer.from([1, 2]);
    await writeFuseFile(fs, "/stream", (async function* () {
      yield fragment;
      fragment.fill(3);
      yield fragment;
    })());
    expect(await readFuseFile(fs, "/stream")).toEqual(Uint8Array.of(1, 2, 3, 3));
    const prefix = readFuseFileStream(fs, "/stream", { endExclusive: 3, chunkSize: 1 });
    expect(await collectBytes(prefix, { maxBytes: 3 })).toEqual(Uint8Array.of(1, 2, 3));
    const range = readFuseFileStream(fs, "/stream", { start: 1, endExclusive: 3 });
    if (seekable) expect(await collectBytes(range, { maxBytes: 2 })).toEqual(Uint8Array.of(2, 3));
    else await expect(range.next()).rejects.toMatchObject({ code: "ESPIPE" });
  });

  it("preserves descendants on empty-directory removal", async () => {
    const fs = own(create());
    await mkdirFusePath(fs, "/dir");
    await writeFuseFile(fs, "/dir/child", Uint8Array.of(1));
    await expect(rmdirFusePath(fs, "/dir")).rejects.toMatchObject({ code: "ENOTEMPTY" });
    expect(await readFuseFile(fs, "/dir/child")).toEqual(Uint8Array.of(1));
  });
});

it("retains hardlink identity and metadata through read-only, mount and overlay views", async () => {
  const lower = own(createMemoryFuseFileSystem());
  await writeFuseFile(lower, "/file", Uint8Array.of(1));
  await linkFusePath(lower, "/file", "/alias");
  const readonly = own(createReadOnlyFuseFileSystem(lower));
  const overlay = own(createOverlayFuseFileSystem({ lower, upper: own(createMemoryFuseFileSystem()) }));
  const mounted = own(createMountFuseFileSystem([
    { path: "/", core: own(createMemoryFuseFileSystem()), readOnly: false },
    { path: "/view", core: readonly, readOnly: false }, { path: "/overlay", core: overlay, readOnly: false },
  ]));
  const original = await resolveFusePath(lower, "/file");
  const alias = await resolveFusePath(mounted, "/view/alias");
  const viaOverlay = await resolveFusePath(mounted, "/overlay/file");
  try {
    expect(await compareFuseInodes(lower, original.ino, mounted, alias.ino, {})).toBe(true);
    expect(await compareFuseInodes(mounted, viaOverlay.ino, lower, original.ino, {})).toBe(true);
    expect(alias.attr).toMatchObject({
      identityDomain: original.attr.identityDomain, ino: original.attr.ino, nlink: 2n,
    });
    await expect(writeFuseFile(readonly, "/file", Uint8Array.of(2))).rejects.toMatchObject({ code: "EROFS" });
    await expect(writeFuseFile(overlay, "/file", Uint8Array.of(3))).rejects.toMatchObject({ code: "ENOTSUP" });
    expect(await readFuseFile(lower, "/alias")).toEqual(Uint8Array.of(1));
  } finally { await viaOverlay.forget(); await alias.forget(); await original.forget(); }
});

it.each(["owned", "opaque"] as const)("compares retained S3 aliases across independent cores with %s storage proofs", async mode => {
  const transport = new MockS3Client({ buckets: ["test"] });
  if (mode === "opaque") {
    const head = transport.headObject.bind(transport);
    // A remote response carries metadata, but not the store's private ownership proof.
    vi.spyOn(transport, "headObject").mockImplementation(async (...args) => structuredClone(await head(...args)));
  }
  const root = own(createS3FuseFileSystem({ transport, bucket: "test" }));
  const prefixed = own(createS3FuseFileSystem({ transport, bucket: "test", prefix: "dir" }));
  const wrapped = own(createReadOnlyFuseFileSystem(prefixed));
  const memory = own(createMemoryFuseFileSystem());
  await mkdirFusePath(root, "/dir");
  await writeFuseFile(root, "/dir/file", Uint8Array.of(1));
  await writeFuseFile(memory, "/file", Uint8Array.of(1));
  expect(await readFuseFile(wrapped, "/file")).toEqual(Uint8Array.of(1));
  const original = await resolveFusePath(root, "/dir/file");
  const alias = await resolveFusePath(prefixed, "/file");
  const view = await resolveFusePath(wrapped, "/file");
  const local = await resolveFusePath(memory, "/file");
  try {
    expect(await compareFuseInodes(prefixed, alias.ino, wrapped, view.ino, {})).toBe(true);
    expect(await compareFuseInodes(root, original.ino, wrapped, view.ino, {})).toBe(mode === "owned" ? true : undefined);
    expect(await compareFuseInodes(memory, local.ino, wrapped, view.ino, {})).toBe(mode === "owned" ? false : undefined);
    await expect(wrapped.unlink!(wrapped.root, new TextEncoder().encode("file"))).rejects.toMatchObject({ code: "EROFS" });
  } finally { await local.forget(); await view.forget(); await alias.forget(); await original.forget(); }
});

it("copies bytes between distinct machine handles and renames using retained parent directories", async () => {
  const bytes = Uint8Array.of(0, 255, 128, 10);
  const source = nativeRealStat({ mode: 0o100644, ino: 2n, size: 4n });
  const destination = nativeRealStat({ mode: 0o100600, ino: 3n });
  const binding = {
    ...nativeRealBinding(),
    realSetattr: vi.fn(async () => ({ errno: 0, stat: destination })),
    realWrite: vi.fn(async () => ({ errno: 0, count: bytes.length })),
    realRename: vi.fn(async () => ({ errno: 0 })),
  };
  vi.mocked(loadNativeSeekBinding).mockResolvedValue(binding);
  binding.realLookup.mockImplementation(async (parent, name) => {
    if (parent !== 10) return { errno: 9 };
    switch (new TextDecoder().decode(name)) {
      case "source": return { errno: 0, fd: 11, stat: source };
      case "copy": return { errno: 0, fd: 12, stat: destination };
      default: return { errno: 2 };
    }
  });
  binding.realOpen.mockImplementation(async fd => fd === 11 ? { errno: 0, fd: 21 }
    : fd === 12 ? { errno: 0, fd: 22 } : { errno: 9 });
  binding.realGetattr.mockImplementation(async fd => ({
    errno: 0, stat: fd === 10 ? nativeRealStat() : fd === 11 || fd === 21 ? source : destination,
  }));
  binding.realRead.mockResolvedValueOnce({ errno: 0, bytes }).mockResolvedValueOnce({ errno: 0, bytes: new Uint8Array() });
  const fs = own(await openRealFuseFileSystem("/machine"));
  await createNodeFsBridge(fs).copyFile("/source", "/copy");
  expect(binding.realOpen.mock.calls).toEqual([[11, 0], [12, 1]]);
  expect(binding.realSetattr).toHaveBeenCalledExactlyOnceWith(22, { size: 0n });
  expect(binding.realRead.mock.calls).toEqual([[21, 0n, 65536], [21, 4n, 65536]]);
  expect(binding.realWrite).toHaveBeenCalledExactlyOnceWith(22, 0n, bytes);
  expect(binding.realClose.mock.calls.flat().sort()).toEqual([11, 11, 12, 12, 21, 22]);
  await renameFusePath(fs, "/copy", "/moved");
  const name = new TextEncoder();
  expect(binding.realRename).toHaveBeenCalledExactlyOnceWith(10, name.encode("copy"), 10, name.encode("moved"), 0);
  await fs.destroy();
  expect(binding.realClose.mock.calls.flat().sort()).toEqual([10, 11, 11, 12, 12, 12, 21, 22]);
});

it("anchors absolute symlinks at the retained machine root", async () => {
  const binding = nativeRealBinding();
  vi.mocked(loadNativeSeekBinding).mockResolvedValue(binding);
  const name = new TextEncoder();
  binding.realLookup.mockResolvedValueOnce({ errno: 0, fd: 11, stat: nativeRealStat({ mode: 0o120777, ino: 2n }) });
  binding.realReadlink.mockResolvedValue({ errno: 0, bytes: name.encode("/outside/secret") });
  const fs = own(await openRealFuseFileSystem("/machine"));
  await expect(readFuseFile(fs, "/escape")).rejects.toMatchObject({ code: "ENOENT" });
  expect(binding.realRoot).toHaveBeenCalledExactlyOnceWith(name.encode("/machine"));
  expect(binding.realLookup.mock.calls).toEqual([[10, name.encode("escape")], [10, name.encode("outside")]]);
  expect(binding.realOpen).not.toHaveBeenCalled();
  expect(binding.realClose).toHaveBeenCalledWith(11);
});

it("preserves a machine inode's advisory allocation through a read-only view", async () => {
  const binding = nativeRealBinding();
  vi.mocked(loadNativeSeekBinding).mockResolvedValue(binding);
  const stat = nativeRealStat({ mode: 0o100644, ino: 2n, size: 1n, blocks: 8n });
  binding.realLookup.mockResolvedValue({ errno: 0, fd: 11, stat });
  const fs = own(await openRealFuseFileSystem("/machine"));
  const readonly = own(createReadOnlyFuseFileSystem(fs));
  expect((await statFusePath(readonly, "/file")).allocatedBytes).toBe(4096n);
  expect(binding.realClose).toHaveBeenCalledWith(11);
});

it("requires an existing explicit machine root", async () => {
  const binding = nativeRealBinding();
  vi.mocked(loadNativeSeekBinding).mockResolvedValue(binding);
  binding.realRoot.mockResolvedValue({ errno: 2 });
  await expect(openRealFuseFileSystem("/absent")).rejects.toMatchObject({ code: "ENOENT" });
  expect(binding.realRoot).toHaveBeenCalledExactlyOnceWith(new TextEncoder().encode("/absent"));
  expect(binding.realLookup).not.toHaveBeenCalled();
});

it("collects owned bytes and enforces the collection limit", async () => {
  expect(await collectBytes(toByteSource("data"), { maxBytes: 4 })).toEqual(new TextEncoder().encode("data"));
  await expect(collectBytes(toByteSource("data"), { maxBytes: 3 })).rejects.toBeInstanceOf(FsError);
});
