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

for (const type of ["file", "symlink"] as const) {
  test.each(["rmdir", "rename"])(`lower ${type} link counts survive %s of a hidden alias's ancestors`, async operation => {
    const { fs, lower, seed, bridge, clock } = await fixture();
    await seed.mkdir("/hidden/nested", { recursive: true });
    if (type === "file") await seed.writeFile("/survivor", "content");
    else await seed.symlink("target", "/survivor");
    await seed.link("/survivor", "/hidden/nested/alias");
    const backing = await statFusePath(lower, "/survivor", { followFinal: false });
    const survivor = await fs.lookup(fs.root, bytes("survivor"));
    const handle = type === "file" ? await fs.open(survivor.ino) : undefined;
    try {
      clock.mockReturnValue(2100);
      await bridge.unlink("/hidden/nested/alias");
      const afterUnlink = await fs.getattr(survivor.ino, handle);
      expect(afterUnlink).toMatchObject({ nlink: 1n, ctimeNs: 2100000000n });
      await bridge.rmdir("/hidden/nested");
      expect(await fs.getattr(survivor.ino, handle)).toEqual(afterUnlink);
      if (operation === "rmdir") await bridge.rmdir("/hidden");
      else await bridge.rename("/hidden", "/moved");
      expect(await fs.getattr(survivor.ino, handle)).toEqual(afterUnlink);
      expect((await bridge.lstat("/survivor")).nlink).toBe(1);
      await bridge.mkdir("/hidden");
      expect(await bridge.readdir("/hidden")).toEqual([]);
      expect((await bridge.lstat("/survivor")).nlink).toBe(1);
      expect(await statFusePath(lower, "/survivor", { followFinal: false })).toEqual(backing);
      expect(await seed.readdir("/hidden/nested")).toEqual(["alias"]);
      if (type === "file") expect(await bridge.readFile("/survivor", "utf8")).toBe("content");
      else expect(await bridge.readlink("/survivor")).toBe("target");

      // Reconcile the current subtree, including aliases that were never
      // individually whiteouted and directories created after the removal.
      await seed.mkdir("/hidden/new");
      await seed.link("/survivor", "/hidden/new/alias");
      expect((await fs.getattr(survivor.ino, handle)).nlink).toBe(1n);
      await seed.rename("/hidden/nested/alias", "/visible");
      expect((await fs.getattr(survivor.ino, handle)).nlink).toBe(2n);
      expect((await bridge.lstat("/visible")).nlink).toBe(2);
      await seed.unlink("/hidden/new/alias");
      expect((await bridge.lstat("/survivor")).nlink).toBe(2);
      await seed.writeFile("/rebound", "replacement");
      const rebound = await fs.lookup(fs.root, bytes("rebound"));
      try {
        await seed.link("/rebound", "/hidden/nested/alias");
        expect((await fs.getattr(rebound.ino)).nlink).toBe(1n);
        expect((await bridge.lstat("/rebound")).nlink).toBe(1);
        expect((await bridge.lstat("/survivor")).nlink).toBe(2);
      } finally { await fs.forget(rebound.ino, 1); }
      await seed.rename("/hidden", "/restored");
      expect((await bridge.lstat("/rebound")).nlink).toBe(2);
      expect((await bridge.lstat("/restored/nested/alias")).nlink).toBe(2);
    } finally {
      if (handle) await fs.release(survivor.ino, handle);
      await fs.forget(survivor.ino, 1);
    }
  });

  test(`lower ${type} link counts follow whiteouts rebound to a different inode`, async () => {
    const { fs, lower, seed, bridge } = await fixture();
    if (type === "file") await seed.writeFile("/survivor", "new content");
    else await seed.symlink("new target", "/survivor");
    await seed.link("/survivor", "/fresh");
    const survivor = await fs.lookup(fs.root, bytes("survivor"));
    const handle = type === "file" ? await fs.open(survivor.ino) : undefined;
    try {
      await bridge.unlink("/alias");
      await bridge.unlink("/other/last");
      for (const path of ["/alias", "/other/last"]) {
        await seed.unlink(path);
        await seed.link("/survivor", path);
      }
      const backing = await statFusePath(lower, "/survivor", { followFinal: false });
      expect(backing.nlink).toBe(4n);
      expect((await fs.getattr(survivor.ino, handle)).nlink).toBe(2n);
      expect((await bridge.lstat("/survivor")).nlink).toBe(2);
      expect((await bridge.lstat("/fresh")).nlink).toBe(2);
      expect((await bridge.stat("/file")).nlink).toBe(1);
      await expect(bridge.lstat("/alias")).rejects.toMatchObject({ code: "ENOENT" });
      expect(await bridge.readdir("/other")).toEqual([]);
      if (type === "file") expect(await bridge.readFile("/survivor", "utf8")).toBe("new content");
      else expect(await bridge.readlink("/survivor")).toBe("new target");
      expect(await statFusePath(lower, "/survivor", { followFinal: false })).toMatchObject({
        nlink: backing.nlink, ctimeNs: backing.ctimeNs, mtimeNs: backing.mtimeNs,
      });
      await seed.rename("/alias", "/visible");
      expect((await fs.getattr(survivor.ino, handle)).nlink).toBe(3n);
      await seed.unlink("/other/last");
      expect((await bridge.lstat("/survivor")).nlink).toBe(3);
      await seed.rename("/visible", "/alias");
      await seed.unlink("/survivor");
      await seed.unlink("/fresh");
      // The retained inode's only lower name is now hidden. Reusing its old
      // visible path for another inode must not make that link visible again.
      await seed.writeFile("/survivor", "replacement");
      expect((await fs.getattr(survivor.ino, handle)).nlink).toBe(0n);
      await seed.rename("/alias", "/restored");
      expect((await fs.getattr(survivor.ino, handle)).nlink).toBe(1n);
      expect((await bridge.lstat("/restored")).nlink).toBe(1);
    } finally {
      if (handle) await fs.release(survivor.ino, handle);
      await fs.forget(survivor.ino, 1);
    }
  });

  test.each(["unlink", "rename", "replace", "move parent"])(`lower ${type} link counts follow external %s of a hidden binding`, async operation => {
    const { fs, lower, seed, bridge, clock } = await fixture();
    await seed.mkdir("/hidden");
    if (type === "file") await seed.writeFile("/survivor", "content");
    else await seed.symlink("target", "/survivor");
    await seed.link("/survivor", "/hidden/alias");
    const survivor = await fs.lookup(fs.root, bytes("survivor"));
    const handle = type === "file" ? await fs.open(survivor.ino) : undefined;
    try {
      clock.mockReturnValue(2100);
      await bridge.unlink("/hidden/alias");
      expect(await fs.getattr(survivor.ino, handle)).toMatchObject({ nlink: 1n, ctimeNs: 2100000000n });
      clock.mockReturnValue(3200);
      if (operation === "unlink") await seed.unlink("/hidden/alias");
      else if (operation === "rename") await seed.rename("/hidden/alias", "/moved");
      else if (operation === "move parent") await seed.rename("/hidden", "/moved");
      else {
        await seed.unlink("/hidden/alias");
        await seed.writeFile("/hidden/alias", "replacement");
      }
      const expected = operation === "rename" || operation === "move parent" ? 2n : 1n;
      const backing = await statFusePath(lower, "/survivor", { followFinal: false });
      expect(backing.nlink).toBe(expected);
      expect(await fs.getattr(survivor.ino, handle)).toMatchObject({ nlink: expected });
      expect((await bridge.lstat("/survivor")).nlink).toBe(Number(expected));
      if (expected === 2n) {
        expect((await bridge.lstat(operation === "rename" ? "/moved" : "/moved/alias")).nlink).toBe(2);
      }
      expect(await statFusePath(lower, "/survivor", { followFinal: false })).toEqual(backing);
      if (type === "file") expect(await bridge.readFile("/survivor", "utf8")).toBe("content");
      else expect(await bridge.readlink("/survivor")).toBe("target");
      await expect(bridge.lstat("/hidden/alias")).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      if (handle) await fs.release(survivor.ino, handle);
      await fs.forget(survivor.ino, 1);
    }
  });
}

test("hidden subtree reconciliation reads every page without following directory symlinks", async () => {
  const { fs, seed, bridge } = await fixture();
  await seed.mkdir("/hidden");
  await bridge.rmdir("/hidden");
  for (let index = 0; index < 129; index++) await seed.writeFile(`/hidden/f${index}`, "unrelated");
  await seed.symlink("/other", "/hidden/directory-link");
  await seed.mkdir("/hidden/nested");
  await seed.link("/file", "/hidden/nested/alias");
  expect((await bridge.lstat("/file")).nlink).toBe(3);
  expect((await bridge.lstat("/other/last")).nlink).toBe(3);
  await bridge.unlink("/file");
  await bridge.unlink("/alias");
  const other = await fs.lookup(fs.root, bytes("other"));
  const retained = await fs.lookup(other.ino, bytes("last"));
  try {
    await bridge.unlink("/other/last");
    await bridge.rmdir("/other");
    expect((await fs.getattr(retained.ino)).nlink).toBe(0n);
    await seed.rename("/hidden/nested/alias", "/restored");
    expect((await fs.getattr(retained.ino)).nlink).toBe(1n);
    expect((await bridge.lstat("/restored")).nlink).toBe(1);
  } finally { await fs.forget(retained.ino, 1); await fs.forget(other.ino, 1); }
});

test("hidden bindings are counted again when restored and independently across aliases", async () => {
  const { fs, seed, bridge } = await fixture();
  await bridge.unlink("/alias");
  await bridge.unlink("/other/last");
  expect((await bridge.stat("/file")).nlink).toBe(1);
  await seed.rename("/alias", "/moved");
  expect((await bridge.stat("/file")).nlink).toBe(2);
  await seed.rename("/moved", "/alias");
  expect((await bridge.stat("/file")).nlink).toBe(1);
  await seed.unlink("/other/last");
  expect((await bridge.stat("/file")).nlink).toBe(1);
  const file = await fs.lookup(fs.root, bytes("file"));
  try {
    const receipt = await fs.unlink!(fs.root, bytes("file"), { returnReceipt: true });
    expect(receipt?.entry.nlink).toBe(0n);
    expect((await fs.getattr(file.ino)).nlink).toBe(0n);
    await seed.rename("/alias", "/resurrected");
    expect((await fs.getattr(file.ino)).nlink).toBe(1n);
    expect((await bridge.stat("/resurrected")).nlink).toBe(1);
  } finally { await fs.forget(file.ino, 1); }
});

test("moving a hidden binding's parent invalidates overlay metadata revisions", async () => {
  const { fs, seed, bridge } = await fixture();
  await bridge.unlink("/other/last");
  const file = await fs.lookup(fs.root, bytes("file"));
  try {
    await seed.rename("/other", "/moved");
    await expect(fs.getattr(file.ino, undefined, { expected: file.attr.revision! })).rejects.toMatchObject({ code: "EAGAIN" });
    const after = await fs.getattr(file.ino);
    expect(after.nlink).toBe(3n);
    expect(after.revision).not.toBe(file.attr.revision);
  } finally { await fs.forget(file.ino, 1); }
});

test("hiding lower aliases does not admit identity-preserving copy-up", async () => {
  const { fs, bridge } = await fixture();
  await bridge.unlink("/alias"); await bridge.unlink("/other/last");
  expect(await statFusePath(fs, "/file")).toMatchObject({ nlink: 1n, preserveIdentityPublication: false });
});

test.each(["unlink", "rename"])("nested overlay link counts follow a backing %s", async operation => {
  const { fs: lower, seed } = await fixture();
  const upper = createMemoryFuseFileSystem(), fs = createOverlayFuseFileSystem({ upper, lower });
  try {
    const bridge = createNodeFsBridge(fs);
    await bridge.unlink("/alias");
    if (operation === "unlink") await seed.unlink("/alias");
    else await seed.rename("/alias", "/moved");
    expect((await bridge.stat("/file")).nlink).toBe(operation === "unlink" ? 2 : 3);
  } finally { await fs.destroy(); await upper.destroy(); }
});

test.each([false, true])("guarded metadata rejects a backing change during hidden-binding reconciliation (rebound: %s)", async rebound => {
  const { fs, lower, seed, bridge } = await fixture();
  await bridge.unlink("/alias");
  if (rebound) {
    await seed.writeFile("/survivor", "new content");
    await seed.unlink("/alias");
    await seed.link("/survivor", "/alias");
    await seed.link("/survivor", "/fresh");
  }
  const file = await fs.lookup(fs.root, bytes(rebound ? "survivor" : "file"));
  const lookup = lower.lookup;
  let raced = false;
  const observation = vi.spyOn(lower, "lookup").mockImplementation(async (parent, name, options) => {
    if (!raced && new TextDecoder().decode(name) === "alias") {
      raced = true;
      await seed.unlink(rebound ? "/fresh" : "/other/last");
    }
    return lookup(parent, name, options);
  });
  try {
    await expect(fs.getattr(file.ino, undefined, { expected: file.attr.revision! })).rejects.toMatchObject({ code: "EAGAIN" });
    expect(raced).toBe(true);
    expect((await fs.getattr(file.ino)).nlink).toBe(1n);
  } finally { observation.mockRestore(); await fs.forget(file.ino, 1); }
});
