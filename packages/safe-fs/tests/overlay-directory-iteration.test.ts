import { expect, it, onTestFinished, vi } from "vitest";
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
