import { expect, it, onTestFinished, vi } from "vitest";
import type { FuseEntry } from "../src/contracts/fuse.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createOverlayFuseFileSystem } from "../src/fs/overlay/index.js";
import { mkdirFusePath, renameFusePath, symlinkFusePath } from "../src/fs/fuse-path-mutations.js";
import { readFuseFile, resolveFusePath, writeFuseFile } from "../src/fs/fuse-runtime.js";

const bytes = (value: string) => new TextEncoder().encode(value);
function fixture() {
  const upper = createMemoryFuseFileSystem(), lower = createMemoryFuseFileSystem();
  const fs = createOverlayFuseFileSystem({ upper, lower });
  onTestFinished(async () => { await fs.destroy(); await lower.destroy(); await upper.destroy(); });
  return { fs, upper, lower };
}

it("leaf renames do not scan unrelated retained overlay inodes", async () => {
  const { fs, upper } = fixture();
  const retained: FuseEntry[] = [];
  await writeFuseFile(upper, "/target", bytes("value"));
  let visits = 0;
  try {
    for (let index = 0; index < 1024; index++) {
      await writeFuseFile(upper, `/f${index}`, bytes("x"));
      retained.push(await fs.lookup(fs.root, bytes(`f${index}`)));
    }
    const values = Map.prototype.values;
    const spy = vi.spyOn(Map.prototype, "values").mockImplementation(function (this: Map<unknown, unknown>) {
      const iterator = values.call(this), next = iterator.next.bind(iterator);
      iterator.next = () => {
        const entry = next(), value: unknown = entry.value;
        if (!entry.done && value && typeof value === "object" && "path" in value
          && typeof value.path === "string" && "children" in value && value.children instanceof Map
          && "ino" in value) visits++;
        return entry;
      };
      return iterator;
    });
    try {
      for (let index = 0; index < 64; index++) {
        await renameFusePath(fs, index % 2 ? "/moved" : "/target", index % 2 ? "/target" : "/moved");
      }
    } finally { spy.mockRestore(); }
    expect(await readFuseFile(fs, "/target")).toEqual(bytes("value"));
    expect((await fs.getattr(retained[0]!.ino)).size).toBe(1n);
    expect(visits).toBeLessThan(4096);
  } finally {
    for (const entry of retained) await fs.forget(entry.ino, 1);
  }
});

it.each(["file", "symlink", "directory"] as const)("%s renames do not scan unrelated copied symlink origins", async type => {
  const { fs, upper, lower } = fixture();
  await writeFuseFile(lower, "/file", bytes("value"));
  for (let index = 0; index < 1024; index++) {
    await symlinkFusePath(lower, "/file", `/s${index}`);
    await renameFusePath(fs, `/s${index}`, `/m${index}`);
  }
  if (type === "file") await writeFuseFile(upper, "/target", bytes("value"));
  else if (type === "symlink") {
    await symlinkFusePath(lower, "/file", "/source");
    await renameFusePath(fs, "/source", "/target");
  } else {
    await mkdirFusePath(lower, "/source/sub", { recursive: true });
    await writeFuseFile(lower, "/source/sub/file", bytes("value"));
    await symlinkFusePath(lower, "file", "/source/sub/relative");
    await symlinkFusePath(lower, "/file", "/source/sub/absolute");
    await renameFusePath(fs, "/source", "/target");
  }
  let visits = 0;
  const entries = Map.prototype[Symbol.iterator];
  const spy = vi.spyOn(Map.prototype, Symbol.iterator).mockImplementation(function (this: Map<unknown, unknown>) {
    const iterator = entries.call(this), next = iterator.next.bind(iterator);
    iterator.next = () => {
      const entry = next(), value: unknown = entry.value?.[1];
      if (!entry.done && value && typeof value === "object" && "source" in value
        && "target" in value && typeof value.target === "string" && "moves" in value
        && Array.isArray(value.moves)) visits++;
      return entry;
    };
    return iterator;
  });
  try {
    for (let index = 0; index < 64; index++) {
      await renameFusePath(fs, index % 2 ? "/moved" : "/target", index % 2 ? "/target" : "/moved");
    }
  } finally { spy.mockRestore(); }
  for (const path of type === "directory" ? ["/target/sub/relative", "/target/sub/absolute"] : ["/target"]) {
    expect(await readFuseFile(fs, path)).toEqual(bytes("value"));
  }
  expect(await readFuseFile(fs, "/m0")).toEqual(bytes("value"));
  expect(visits).toBeLessThan(4096);
});

it.each(["upper", "lower"] as const)("directory renames preserve retained %s grandchildren through nested moves and replacement", async layer => {
  const { fs, upper, lower } = fixture();
  await mkdirFusePath(layer === "upper" ? upper : lower, "/tree/sub", { recursive: true });
  await writeFuseFile(layer === "upper" ? upper : lower, "/tree/sub/file", bytes("value"));
  await mkdirFusePath(upper, "/destination/empty", { recursive: true });
  const tree = await fs.lookup(fs.root, bytes("tree"));
  const sub = await fs.lookup(tree.ino, bytes("sub"));
  const file = await fs.lookup(sub.ino, bytes("file"));
  const fh = await fs.open(file.ino);
  await fs.forget(file.ino, 1);
  await fs.forget(sub.ino, 1);
  await fs.forget(tree.ino, 1);
  try {
    await renameFusePath(fs, "/tree", "/moved");
    await renameFusePath(fs, "/moved/sub", "/destination/empty");
    await renameFusePath(fs, "/destination", "/final");
    expect(await fs.read(file.ino, fh, 0n, 5)).toEqual(bytes("value"));
    expect(await readFuseFile(fs, "/final/empty/file")).toEqual(bytes("value"));
    const child = await resolveFusePath(fs, "/final/empty/file");
    try { expect(child.ino).toBe(file.ino); }
    finally { await child.forget(); }
    await expect(fs.getattr(tree.ino)).rejects.toMatchObject({ code: "EBADF" });
    if (layer === "lower") {
      await expect(fs.lookup(fs.root, bytes("tree"))).rejects.toMatchObject({ code: "ENOENT" });
      expect(await readFuseFile(lower, "/tree/sub/file")).toEqual(bytes("value"));
    }
  } finally { await fs.release(file.ino, fh); }
  for (const entry of [file, sub]) await expect(fs.getattr(entry.ino)).rejects.toMatchObject({ code: "EBADF" });
});

it("renames retain replaced open descendants and anonymous files until their handles close", async () => {
  const { fs, upper } = fixture();
  await mkdirFusePath(upper, "/tree/sub", { recursive: true });
  await writeFuseFile(upper, "/tree/sub/file", bytes("old"));
  await writeFuseFile(upper, "/tree/sub/replacement", bytes("new"));
  const tree = await fs.lookup(fs.root, bytes("tree"));
  const sub = await fs.lookup(tree.ino, bytes("sub"));
  const file = await fs.lookup(sub.ino, bytes("file"));
  const fh = await fs.open(file.ino);
  const anonymous = await fs.createAnonymous!(sub.ino, 0o600);
  await fs.write!(anonymous.ino, anonymous.fh, 0n, bytes("scratch"));
  await fs.forget(anonymous.ino, 1);
  await fs.forget(file.ino, 1);
  await fs.forget(sub.ino, 1);
  await fs.forget(tree.ino, 1);
  try {
    await renameFusePath(fs, "/tree/sub/replacement", "/tree/sub/file");
    await renameFusePath(fs, "/tree", "/moved");
    await renameFusePath(fs, "/moved/sub", "/nested");
    await renameFusePath(fs, "/nested", "/final");
    expect(await readFuseFile(fs, "/final/file")).toEqual(bytes("new"));
    expect(await fs.read(file.ino, fh, 0n, 3)).toEqual(bytes("old"));
    expect((await fs.getattr(file.ino, fh)).nlink).toBe(0n);
    expect(await fs.read(anonymous.ino, anonymous.fh, 0n, 7)).toEqual(bytes("scratch"));
    await expect(fs.getattr(tree.ino)).rejects.toMatchObject({ code: "EBADF" });
  } finally {
    await fs.release(file.ino, fh);
    await fs.release(anonymous.ino, anonymous.fh);
  }
  for (const entry of [file, sub, anonymous]) await expect(fs.getattr(entry.ino)).rejects.toMatchObject({ code: "EBADF" });
});
