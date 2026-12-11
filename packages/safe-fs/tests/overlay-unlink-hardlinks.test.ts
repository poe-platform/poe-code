import { expect, onTestFinished, test, vi } from "vitest";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createOverlayFuseFileSystem } from "../src/fs/overlay/index.js";
import { statFusePath } from "../src/fs/fuse-runtime.js";
import { createNodeFsBridge } from "../src/node/filesystem.js";

const bytes = (value: string) => new TextEncoder().encode(value);

async function fixture() {
  const clock = vi.spyOn(Date, "now").mockReturnValue(1000);
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
  const fs = createOverlayFuseFileSystem({ upper, lower });
  onTestFinished(async () => { await fs.destroy(); await upper.destroy(); await lower.destroy(); clock.mockRestore(); });
  const seed = createNodeFsBridge(lower), bridge = createNodeFsBridge(fs);
  await seed.writeFile("/file", "content");
  await seed.link("/file", "/alias");
  await seed.mkdir("/other");
  await seed.link("/file", "/other/last");
  return { fs, lower, upper, seed, bridge, clock };
}

test("lower unlink updates every alias and retained handle without changing the backing inode", async () => {
  const { fs, lower, upper, seed, bridge, clock } = await fixture();
  const original = await statFusePath(lower, "/file");
  const file = await fs.lookup(fs.root, bytes("file")), alias = await fs.lookup(fs.root, bytes("alias"));
  const fileHandle = await fs.open(file.ino), aliasHandle = await fs.open(alias.ino);
  clock.mockReturnValue(2100);
  const receipt = await fs.unlink!(fs.root, bytes("alias"), { expected: alias.attr.revision!, returnReceipt: true });
  const after = await fs.getattr(file.ino);
  expect(after).toMatchObject({ nlink: 2n, ctimeNs: 2100000000n, mtimeNs: original.mtimeNs, atimeNs: original.atimeNs });
  expect(after.revision).not.toBe(file.attr.revision);
  expect(after.changeVersion).not.toBe(file.attr.changeVersion);
  expect(receipt?.entry).toEqual(after);
  expect(await fs.getattr(alias.ino, aliasHandle)).toEqual(after);
  expect(await fs.getattr(file.ino, fileHandle)).toEqual(after);
  await expect(fs.getattr(file.ino, fileHandle, { expected: file.attr.revision! })).rejects.toMatchObject({ code: "EAGAIN" });
  await fs.getattr(alias.ino, aliasHandle, { expected: after.revision! });
  await fs.release(file.ino, fileHandle); await fs.release(alias.ino, aliasHandle);
  await fs.forget(file.ino, 1); await fs.forget(alias.ino, 1);
  // All caller-owned references are gone. The third alias was never looked up.
  expect(await statFusePath(fs, "/file")).toEqual(after);
  expect(await statFusePath(fs, "/other/last")).toEqual(after);
  clock.mockReturnValue(3200);
  await bridge.unlink("/file");
  expect(await bridge.stat("/other/last")).toMatchObject({ nlink: 1, ctimeMs: 3200 });
  expect(await statFusePath(lower, "/file")).toEqual(original);
  expect(await bridge.readFile("/other/last", "utf8")).toBe("content");
  await expect(bridge.stat("/file")).rejects.toMatchObject({ code: "ENOENT" });
  await expect(bridge.stat("/alias")).rejects.toMatchObject({ code: "ENOENT" });
  expect(await seed.readdir("/")).toEqual(["file", "alias", "other"]);
  expect(await createNodeFsBridge(upper).readdir("/")).toEqual([]);
});

test("last lower unlink reports zero links to retained handles and isolates replacement files", async () => {
  const { fs, bridge, clock } = await fixture();
  await bridge.unlink("/alias"); await bridge.unlink("/other/last");
  const file = await fs.lookup(fs.root, bytes("file")), handle = await fs.open(file.ino);
  clock.mockReturnValue(2100);
  const receipt = await fs.unlink!(fs.root, bytes("file"), { returnReceipt: true });
  expect(receipt?.entry).toMatchObject({ nlink: 0n, ctimeNs: 2100000000n });
  expect(await fs.getattr(file.ino, handle)).toEqual(receipt?.entry);
  expect(new TextDecoder().decode(await fs.read(file.ino, handle, 0n, 7))).toBe("content");
  clock.mockReturnValue(3200);
  await bridge.writeFile("/file", "new");
  await bridge.link("/file", "/new-alias");
  expect(await bridge.stat("/file")).toMatchObject({ nlink: 2, ctimeMs: 3200 });
  await bridge.unlink("/new-alias");
  expect(await bridge.stat("/file")).toMatchObject({ nlink: 1, ctimeMs: 3200 });
  expect(await fs.getattr(file.ino, handle)).toMatchObject({ nlink: 0n, ctimeNs: 2100000000n });
  await fs.release(file.ino, handle); await fs.forget(file.ino, 1);
});

test("failed lower unlinks preserve alias metadata and revisions", async () => {
  const { fs, bridge, clock } = await fixture();
  const file = await fs.lookup(fs.root, bytes("file"));
  clock.mockReturnValue(2100);
  await bridge.unlink("/alias");
  const before = await fs.getattr(file.ino);
  clock.mockReturnValue(3200);
  await expect(fs.unlink!(fs.root, bytes("file"), { expected: file.attr.revision! })).rejects.toMatchObject({ code: "EAGAIN" });
  await expect(bridge.unlink("/alias")).rejects.toMatchObject({ code: "ENOENT" });
  await expect(fs.unlink!(fs.root, bytes("file"), { signal: AbortSignal.abort() })).rejects.toThrow();
  expect(await fs.getattr(file.ino)).toEqual(before);
  expect(await bridge.readFile("/file", "utf8")).toBe("content");
  await fs.forget(file.ino, 1);
});

test("lower aliases share unlink metadata through a nested overlay's distinct inode tokens", async () => {
  const { fs: lower, bridge: seed, clock } = await fixture();
  const upper = createMemoryFuseFileSystem(), fs = createOverlayFuseFileSystem({ upper, lower });
  try {
    const bridge = createNodeFsBridge(fs);
    const file = await fs.lookup(fs.root, bytes("file"));
    clock.mockReturnValue(2100);
    await bridge.unlink("/alias");
    expect(await fs.getattr(file.ino)).toMatchObject({ nlink: 2n, ctimeNs: 2100000000n });
    await fs.forget(file.ino, 1);
    expect(await bridge.stat("/other/last")).toMatchObject({ nlink: 2, ctimeMs: 2100 });
    expect(await seed.stat("/file")).toMatchObject({ nlink: 3, ctimeMs: 1000 });
  } finally { await fs.destroy(); await upper.destroy(); }
});

test("permission failures preserve lower inode metadata", async () => {
  const { fs, lower, seed, bridge, clock } = await fixture();
  await seed.chmod("/other", 0o500);
  const before = await statFusePath(fs, "/file"), backing = await statFusePath(lower, "/file");
  clock.mockReturnValue(2100);
  await expect(bridge.unlink("/other/last")).rejects.toMatchObject({ code: "EACCES" });
  expect(await statFusePath(fs, "/file")).toEqual(before);
  expect(await statFusePath(lower, "/file")).toEqual(backing);
  expect(await bridge.readdir("/")).toEqual(["file", "alias", "other"]);
});

test("guarded metadata rejects an alias unlink during its backing observation", async () => {
  const { fs, lower, bridge, clock } = await fixture();
  const file = await fs.lookup(fs.root, bytes("file"));
  const getattr = lower.getattr;
  let raced = false;
  const observation = vi.spyOn(lower, "getattr").mockImplementation(async (ino, fh, options) => {
    const stat = await getattr(ino, fh, options);
    if (options?.expected && !raced) {
      raced = true;
      clock.mockReturnValue(2100);
      await bridge.unlink("/alias");
    }
    return stat;
  });
  try {
    await expect(fs.getattr(file.ino, undefined, { expected: file.attr.revision! })).rejects.toMatchObject({ code: "EAGAIN" });
    expect(raced).toBe(true);
    expect(await fs.getattr(file.ino)).toMatchObject({ nlink: 2n, ctimeNs: 2100000000n });
  } finally { observation.mockRestore(); await fs.forget(file.ino, 1); }
});
