import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createMountFuseFileSystem } from "../src/fs/mount/fuse.js";
import { iterateFuseDirectory, writeFuseFile, statFusePath } from "../src/fs/fuse-runtime.js";
import { mkdirFusePath, renameFusePath, symlinkFusePath, removeFusePath } from "../src/fs/fuse-path-mutations.js";

const bytes = (value: string) => new TextEncoder().encode(value);
const text = (value: Uint8Array) => new TextDecoder().decode(value);

it("mount enumeration pulls bounded pages and retires on early exit", async () => {
  const root = createMemoryFuseFileSystem();
  const reads = vi.fn(async (...[, , offset]: Parameters<typeof root.readdir>) => ({ entries: [{ name: bytes(String(offset)), type: "file" as const, nextOffset: offset + 1n }], eof: false }));
  const releasedir = vi.fn(root.releasedir.bind(root));
  const mounted = createMountFuseFileSystem([{ path: "/", core: { ...root, readdir: reads, releasedir }, readOnly: false }]);
  try {
    const iterator = iterateFuseDirectory(mounted, "/");
    expect(reads).not.toHaveBeenCalled();
    expect(text((await iterator.next()).value!.name)).toBe("0");
    expect(reads.mock.calls.length).toBeGreaterThan(0);
    expect(reads.mock.calls.length).toBeLessThanOrEqual(128);
    await iterator.return(undefined);
    expect(releasedir).toHaveBeenCalledTimes(1);
  } finally { await mounted.destroy(); await root.destroy(); }
});

it("mount enumeration applies synthetic children and shadowing", async () => {
  const root = createMemoryFuseFileSystem(), leaf = createMemoryFuseFileSystem();
  await writeFuseFile(root, "/shadow", new Uint8Array()); await writeFuseFile(root, "/visible", new Uint8Array());
  const mounted = createMountFuseFileSystem([{ path: "/", core: root, readOnly: false },
    ...["/shadow/deep", "/synthetic/a", "/synthetic/b"].map(path => ({ path, core: leaf, readOnly: false }))]);
  try {
    const rows = [];
    for await (const entry of iterateFuseDirectory(mounted, "/")) rows.push({ name: text(entry.name), type: entry.type });
    expect(rows.sort((a, b) => a.name.localeCompare(b.name))).toEqual([
      { name: "shadow", type: "directory" }, { name: "synthetic", type: "directory" }, { name: "visible", type: "file" },
    ]);
    const synthetic = [];
    for await (const entry of iterateFuseDirectory(mounted, "/synthetic")) synthetic.push(text(entry.name));
    expect(synthetic.sort()).toEqual(["a", "b"]);
  } finally { await mounted.destroy(); await root.destroy(); await leaf.destroy(); }
});

it("mount iterators do not hold namespace locks while the consumer is paused", async () => {
  const root = createMemoryFuseFileSystem(); await mkdirFusePath(root, "/entries");
  await writeFuseFile(root, "/entries/a", new Uint8Array()); await writeFuseFile(root, "/other", new Uint8Array());
  const mounted = createMountFuseFileSystem([{ path: "/", core: root, readOnly: false }]);
  try {
    const iterator = iterateFuseDirectory(mounted, "/entries");
    await iterator.next(); await renameFusePath(mounted, "/other", "/renamed"); await iterator.return(undefined);
    expect(await statFusePath(root, "/renamed")).toMatchObject({ type: "file" });
  } finally { await mounted.destroy(); await root.destroy(); }
});

it("mount enumeration preserves cancellation and closes the backend", async () => {
  const controller = new AbortController(), root = createMemoryFuseFileSystem();
  await writeFuseFile(root, "/one", new Uint8Array()); await writeFuseFile(root, "/two", new Uint8Array());
  const releasedir = vi.fn(root.releasedir.bind(root));
  const mounted = createMountFuseFileSystem([{ path: "/", core: { ...root, releasedir }, readOnly: false }]);
  try {
    const iterator = iterateFuseDirectory(mounted, "/", { signal: controller.signal });
    await iterator.next(); controller.abort(false);
    await expect(iterator.next()).rejects.toBe(false);
    expect(releasedir).toHaveBeenCalledTimes(1);
  } finally { await mounted.destroy(); await root.destroy(); }
});

it("mount enumeration retains the admitted directory when a symlink is replaced", async () => {
  const root = createMemoryFuseFileSystem();
  await mkdirFusePath(root, "/first"); await mkdirFusePath(root, "/second");
  await symlinkFusePath(root, "/first", "/alias");
  await writeFuseFile(root, "/first/one", new Uint8Array()); await writeFuseFile(root, "/first/two", new Uint8Array());
  await writeFuseFile(root, "/second/secret", new Uint8Array());
  const mounted = createMountFuseFileSystem([{ path: "/", core: root, readOnly: false }]);
  try {
    const iterator = iterateFuseDirectory(mounted, "/alias");
    const names = [text((await iterator.next()).value!.name)];
    await removeFusePath(mounted, "/alias"); await symlinkFusePath(mounted, "/second", "/alias");
    for await (const entry of iterator) names.push(text(entry.name));
    expect(names.sort()).toEqual(["one", "two"]);
  } finally { await mounted.destroy(); await root.destroy(); }
});

it("invalid backend names preserve the primary error even if retirement fails", async () => {
  const root = createMemoryFuseFileSystem();
  const close = vi.fn(async (...args: Parameters<typeof root.releasedir>) => { await root.releasedir(...args); throw new Error("close failed"); });
  const mounted = createMountFuseFileSystem([{ path: "/", readOnly: false, core: { ...root, releasedir: close,
    readdir: async () => ({ entries: [{ name: bytes("../escape"), type: "file", nextOffset: 1n }], eof: true }),
  } }]);
  try {
    await expect(iterateFuseDirectory(mounted, "/").next()).rejects.toMatchObject({ code: "EIO" });
    expect(close).toHaveBeenCalledTimes(1);
  } finally { await mounted.destroy(); await root.destroy(); }
});

it("missing paged directory operation refuses mount construction", async () => {
  const root = createMemoryFuseFileSystem();
  try {
    expect(() => createMountFuseFileSystem([{ path: "/", core: { ...root, readdir: undefined } as unknown as typeof root, readOnly: false }])).toThrow(expect.objectContaining({ code: "ENOTSUP" }));
  } finally { await root.destroy(); }
});

it("cancellation during directory acquisition still retires the acquired resource", async () => {
  const root = createMemoryFuseFileSystem(), controller = new AbortController();
  const close = vi.fn(root.releasedir.bind(root)), read = vi.fn(root.readdir.bind(root));
  const mounted = createMountFuseFileSystem([{ path: "/", readOnly: false, core: { ...root, releasedir: close, readdir: read,
    opendir: async (...args) => { const dh = await root.opendir(...args); controller.abort(0); return dh; },
  } }]);
  try {
    await expect(iterateFuseDirectory(mounted, "/", { signal: controller.signal }).next()).rejects.toBe(0);
    expect(read).not.toHaveBeenCalled(); expect(close).toHaveBeenCalledTimes(1);
  } finally { await mounted.destroy(); await root.destroy(); }
});
