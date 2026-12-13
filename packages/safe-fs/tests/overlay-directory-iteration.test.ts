import { expect, it, onTestFinished, vi } from "vitest";
import { FsError } from "../src/contracts/errors.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createOverlayFuseFileSystem } from "../src/fs/overlay/index.js";
import { mkdirFusePath, removeFusePath, symlinkFusePath } from "../src/fs/fuse-path-mutations.js";
import { iterateFuseDirectory, readFuseDirectory, statFusePath, writeFuseFile } from "../src/fs/fuse-runtime.js";

const bytes = (value: string) => new TextEncoder().encode(value);
const names = (rows: Readonly<Awaited<ReturnType<typeof readFuseDirectory>>>) => rows.map(({ name, type }) => ({ name: new TextDecoder().decode(name), type }));
function fixture() {
  const upper = createMemoryFuseFileSystem(), lower = createMemoryFuseFileSystem();
  const fs = createOverlayFuseFileSystem({ upper, lower });
  onTestFinished(async () => { await fs.destroy(); await lower.destroy(); await upper.destroy(); });
  return { fs, upper, lower };
}

it("overlay native enumeration merges names with upper precedence and whiteouts", async () => {
  const { fs, upper, lower } = fixture();
  await mkdirFusePath(upper, "/shared"); await writeFuseFile(upper, "/upper", new Uint8Array());
  await writeFuseFile(lower, "/shared", new Uint8Array()); await writeFuseFile(lower, "/lower", new Uint8Array()); await writeFuseFile(lower, "/removed", new Uint8Array());
  await removeFusePath(fs, "/removed");
  const rows = []; for await (const entry of iterateFuseDirectory(fs, "/")) rows.push(entry);
  expect(names(rows).sort((a, b) => a.name.localeCompare(b.name))).toEqual([
    { name: "lower", type: "file" }, { name: "shared", type: "directory" }, { name: "upper", type: "file" },
  ]);
});

it("overlay pulls native pages lazily and closes early without retaining the directory", async () => {
  const { fs, upper } = fixture();
  await writeFuseFile(upper, "/first", new Uint8Array()); await writeFuseFile(upper, "/second", new Uint8Array());
  let pulls = 0;
  const readdir = upper.readdir.bind(upper);
  vi.spyOn(upper, "readdir").mockImplementation((ino, dh, offset, maximum, options) => {
    if (maximum && ++pulls > 1) throw new Error("unexpected second pull");
    return readdir(ino, dh, offset, maximum, options);
  });
  const closed = vi.spyOn(upper, "releasedir");
  const dh = await fs.opendir(fs.root);
  expect(pulls).toBe(0);
  expect(names((await fs.readdir(fs.root, dh, 0n, 1)).entries)).toEqual([{ name: "first", type: "file" }]);
  await fs.releasedir(fs.root, dh);
  expect(pulls).toBe(1); expect(closed).toHaveBeenCalledOnce();
});

it("overlay bounds backing reads even when the caller allows an unlimited page", async () => {
  const { fs, upper } = fixture();
  await writeFuseFile(upper, "/file", bytes("value"));
  const read = upper.readdir.bind(upper);
  vi.spyOn(upper, "readdir").mockImplementation((...args) => {
    expect(args[3]).toBeLessThanOrEqual(128);
    return read(...args);
  });
  const dh = await fs.opendir(fs.root);
  try {
    expect(await fs.readdir(fs.root, dh, 0n, Number.MAX_SAFE_INTEGER)).toEqual({
      entries: [{ name: bytes("file"), type: "file", nextOffset: 1n }], eof: true,
    });
  } finally { await fs.releasedir(fs.root, dh); }
});

it("overlay cancellation while filtering the last shadowed entry does not issue cookies", async () => {
  const { fs, upper, lower } = fixture();
  for (const layer of [upper, lower]) await writeFuseFile(layer, "/shared", bytes("value"));
  const controller = new AbortController(), lookup = upper.lookup.bind(upper);
  const intercepted = vi.spyOn(upper, "lookup").mockImplementation(async (...args) => {
    const entry = await lookup(...args);
    controller.abort(false);
    return entry;
  });
  const dh = await fs.opendir(fs.root);
  try {
    await expect(fs.readdir(fs.root, dh, 0n, 10, { signal: controller.signal })).rejects.toBe(false);
    intercepted.mockRestore();
    await expect(fs.readdir(fs.root, dh, 1n, 10)).rejects.toMatchObject({ code: "EINVAL" });
    const page = await fs.readdir(fs.root, dh, 0n, 10);
    expect(page.eof).toBe(true);
    expect(page.entries).toEqual([{ name: bytes("shared"), type: "file", nextOffset: 1n }]);
  } finally { await fs.releasedir(fs.root, dh); }
});

it.each(["upper", "lower"] as const)("overlay batches a 128-entry page from %s and replays issued offsets", async layer => {
  const { fs, upper, lower } = fixture(), backing = layer === "upper" ? upper : lower;
  for (let index = 0; index < 256; index++) await writeFuseFile(backing, `/file${index}`, new Uint8Array());
  const reads = vi.spyOn(backing, "readdir");
  const dh = await fs.opendir(fs.root);
  try {
    const first = await fs.readdir(fs.root, dh, 0n, 128);
    expect(first.entries.map(entry => new TextDecoder().decode(entry.name))).toEqual(Array.from({ length: 128 }, (_, index) => `file${index}`));
    expect(reads.mock.calls.filter(call => call[3] > 0).map(call => call[3])).toEqual([128]);
    expect(reads.mock.calls.some(call => call[3] === 0)).toBe(true);
    const second = await fs.readdir(fs.root, dh, 128n, 128);
    expect(second.entries.map(entry => entry.nextOffset)).toEqual(Array.from({ length: 128 }, (_, index) => BigInt(index + 129)));
    expect((await fs.readdir(fs.root, dh, 256n, 128)).eof).toBe(true);
    expect((await fs.readdir(fs.root, dh, 64n, 128)).entries).toEqual([...first.entries.slice(64), ...second.entries.slice(0, 64)]);
    expect((await fs.readdir(fs.root, dh, 0n, 128)).entries).toEqual(first.entries);
  } finally { await fs.releasedir(fs.root, dh); }
});

it.each(["upper", "lower", "mixed"] as const)("overlay reuses issued %s cookies after backward seeks", async layer => {
  const { fs, upper, lower } = fixture();
  const count = 1024, pageSize = 16, repeats = 8;
  for (let index = 0; index < count; index++) {
    const name = `/file${index}`;
    await writeFuseFile(layer === "upper" ? upper : lower, name, new Uint8Array());
    if (layer === "mixed" && index < count / 2) await writeFuseFile(upper, name, new Uint8Array());
  }
  if (layer === "mixed") {
    await writeFuseFile(lower, "/removed", new Uint8Array());
    await removeFusePath(fs, "/removed");
  }
  let visited = 0;
  for (const backing of [upper, lower]) {
    const read = backing.readdir.bind(backing);
    vi.spyOn(backing, "readdir").mockImplementation(async (...args) => {
      const page = await read(...args);
      visited += page.entries.length;
      return page;
    });
  }
  const dh = await fs.opendir(fs.root);
  try {
    const pages = new Map<bigint, Awaited<ReturnType<typeof fs.readdir>>>();
    let offset = 0n;
    for (;;) {
      const page = await fs.readdir(fs.root, dh, offset, pageSize);
      pages.set(offset, page);
      if (page.eof) break;
      offset = page.entries.at(-1)!.nextOffset;
    }
    // Revisit both an evicted early page and the final page, preserving its observed EOF.
    for (const cookie of [16n, BigInt(count - pageSize)]) {
      visited = 0;
      for (let repeat = 0; repeat < repeats; repeat++) {
        expect(await fs.readdir(fs.root, dh, cookie, 0)).toEqual({ entries: [], eof: false });
        const page = await fs.readdir(fs.root, dh, cookie, pageSize);
        expect(page).toEqual(pages.get(cookie));
        page.entries[0]!.name.fill(0); // Returned names must not poison a remembered position.
      }
      expect(visited).toBeLessThanOrEqual(count + repeats * 128);
    }
  } finally { await fs.releasedir(fs.root, dh); }
});

it("overlay fills only the remaining page capacity after duplicates and whiteouts", async () => {
  const { fs, upper, lower } = fixture();
  await mkdirFusePath(upper, "/shared");
  for (const name of ["shared", "removed", "a", "b", "c", "d"])
    await writeFuseFile(lower, `/${name}`, new Uint8Array());
  await removeFusePath(fs, "/removed");
  const reads = vi.spyOn(lower, "readdir"), dh = await fs.opendir(fs.root);
  try {
    const page = await fs.readdir(fs.root, dh, 0n, 4);
    expect(names(page.entries)).toEqual([
      { name: "shared", type: "directory" }, { name: "a", type: "file" },
      { name: "b", type: "file" }, { name: "c", type: "file" },
    ]);
    expect(reads.mock.calls.filter(call => call[3] > 0).map(call => call[3])).toEqual([3, 2]);
    expect(names((await fs.readdir(fs.root, dh, 4n, 1)).entries)).toEqual([{ name: "d", type: "file" }]);
  } finally { await fs.releasedir(fs.root, dh); }
});

it.each([
  { reason: "empty non-EOF page", cookies: [] },
  { reason: "repeated cookie", cookies: [5n, 5n] },
  { reason: "zero continuation cookie", cookies: [5n, 0n] },
  { reason: "negative cookie", cookies: [5n, -1n] },
  { reason: "oversized cookie", cookies: [5n, 2n ** 64n] },
  { reason: "oversized page", cookies: [5n, 9n, 12n] },
])(
  "overlay rejects a batched $reason", async ({ cookies }) => {
    const { fs, upper } = fixture();
    vi.spyOn(upper, "readdir").mockImplementation(async (_ino, _dh, _offset, maximum) => ({
      entries: maximum ? cookies.map((nextOffset, index) => ({ name: bytes(`file${index}`), type: "file", nextOffset })) : [], eof: false,
    }));
    const closed = vi.spyOn(upper, "releasedir"), dh = await fs.opendir(fs.root);
    try { await expect(fs.readdir(fs.root, dh, 0n, 2)).rejects.toMatchObject({ code: "EIO" }); }
    finally { await fs.releasedir(fs.root, dh); }
    expect(closed).toHaveBeenCalledOnce();
  },
);

it.each(["upper", "lower", "overlay"] as const)("overlay revalidates %s generations after a batch", async layer => {
  const { fs, upper, lower } = fixture();
  for (const name of ["a", "b", "c"]) await writeFuseFile(upper, `/${name}`, new Uint8Array());
  const dh = await fs.opendir(fs.root);
  try {
    expect((await fs.readdir(fs.root, dh, 0n, 2)).entries).toHaveLength(2);
    expect((await fs.readdir(fs.root, dh, 2n, 2)).entries).toHaveLength(1);
    await writeFuseFile(layer === "upper" ? upper : layer === "lower" ? lower : fs, "/new", new Uint8Array());
    for (const offset of [2n, 3n]) await expect(fs.readdir(fs.root, dh, offset, 2)).rejects.toMatchObject({ code: "EAGAIN" });
  } finally { await fs.releasedir(fs.root, dh); }
});

it.each(["upper", "lower"] as const)("overlay preserves %s validation refusals after a batch", async layer => {
  const { fs, upper, lower } = fixture();
  for (const name of ["a", "b", "c"]) await writeFuseFile(upper, `/${name}`, new Uint8Array());
  const dh = await fs.opendir(fs.root);
  try {
    expect((await fs.readdir(fs.root, dh, 0n, 2)).entries).toHaveLength(2);
    expect((await fs.readdir(fs.root, dh, 2n, 2)).entries).toHaveLength(1);
    vi.spyOn(layer === "upper" ? upper : lower, "readdir").mockImplementation(async (_ino, _dh, _offset, maximum) => {
      expect(maximum).toBe(0);
      throw new FsError("EACCES");
    });
    for (const offset of [2n, 3n]) await expect(fs.readdir(fs.root, dh, offset, 2)).rejects.toMatchObject({ code: "EACCES" });
  } finally { await fs.releasedir(fs.root, dh); }
});

it("overlay releases its operation queue during consumer pauses and closes on cancellation", async () => {
  const { fs, upper } = fixture();
  await writeFuseFile(upper, "/first", new Uint8Array()); await writeFuseFile(upper, "/second", new Uint8Array());
  const closed = vi.spyOn(upper, "releasedir"), controller = new AbortController();
  const iterator = iterateFuseDirectory(fs, "/", { signal: controller.signal });
  await iterator.next(); await statFusePath(fs, "/first"); controller.abort(false);
  await expect(iterator.next()).rejects.toBe(false); expect(closed).toHaveBeenCalledOnce();
});

it("opaque overlay directories exclude the removed lower directory's children", async () => {
  const { fs, lower } = fixture();
  await mkdirFusePath(lower, "/dir"); await writeFuseFile(lower, "/dir/old", new Uint8Array());
  await removeFusePath(fs, "/dir", { recursive: true }); await mkdirFusePath(fs, "/dir"); await writeFuseFile(fs, "/dir/new", new Uint8Array());
  expect(names(await readFuseDirectory(fs, "/dir"))).toEqual([{ name: "new", type: "file" }]);
});

it("overlay closes a directory acquired concurrently with cancellation", async () => {
  const { fs, upper } = fixture();
  const controller = new AbortController(), open = upper.opendir.bind(upper);
  vi.spyOn(upper, "opendir").mockImplementation(async (ino, options) => {
    const dh = await open(ino, options); controller.abort(0); return dh;
  });
  const closed = vi.spyOn(upper, "releasedir"), pulls = vi.spyOn(upper, "readdir");
  await expect(iterateFuseDirectory(fs, "/", { signal: controller.signal }).next()).rejects.toBe(0);
  expect(pulls).not.toHaveBeenCalled(); expect(closed).toHaveBeenCalledOnce();
});

it("overlay retains directory authority when a symlink is replaced", async () => {
  const { fs, upper } = fixture();
  await mkdirFusePath(upper, "/one"); await mkdirFusePath(upper, "/two");
  await writeFuseFile(upper, "/one/a", new Uint8Array()); await writeFuseFile(upper, "/one/b", new Uint8Array());
  await symlinkFusePath(upper, "/one", "/alias");
  const closed = vi.spyOn(upper, "releasedir");
  const iterator = iterateFuseDirectory(fs, "/alias");
  expect(new TextDecoder().decode((await iterator.next()).value!.name)).toBe("a");
  await removeFusePath(upper, "/alias"); await symlinkFusePath(upper, "/two", "/alias");
  expect(new TextDecoder().decode((await iterator.next()).value!.name)).toBe("b");
  expect((await iterator.next()).done).toBe(true); expect(closed).toHaveBeenCalledOnce();
});

it("overlay rejects invalid child names and preserves the primary error during cleanup", async () => {
  const { fs, upper } = fixture();
  vi.spyOn(upper, "readdir").mockImplementation(async (_ino, _dh, _offset, maximum) => ({
    entries: maximum ? [{ name: bytes("../escape"), type: "file", nextOffset: 1n }] : [], eof: false,
  }));
  const release = upper.releasedir.bind(upper);
  const closed = vi.spyOn(upper, "releasedir").mockImplementation(async (ino, dh) => { await release(ino, dh); throw new Error("retirement failed"); });
  await expect(iterateFuseDirectory(fs, "/").next()).rejects.toMatchObject({ code: "EIO" });
  expect(closed).toHaveBeenCalledOnce();
});
