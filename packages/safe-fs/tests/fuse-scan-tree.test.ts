import type { FuseFileSystem, FuseTreeEntry } from "../src/contracts/fuse.js";
import { expect, test, vi } from "vitest";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createMountFuseFileSystem } from "../src/fs/mount/fuse.js";
import { createQuotaFuseFileSystem } from "../src/fs/quota/fuse.js";
import { mkdirFusePath } from "../src/fs/fuse-path-mutations.js";
import { scopeFuseFileSystem } from "../src/fs/fuse-scoped.js";
import { resolveFusePath } from "../src/fs/fuse-runtime.js";

const bytes = (value: string) => new TextEncoder().encode(value);

test("tree metadata crosses quota scope but stops only at the nested mount route", async () => {
  const root = createMemoryFuseFileSystem();
  const home = createMemoryFuseFileSystem();
  const skills = createMemoryFuseFileSystem();
  await mkdirFusePath(home, "/visible");
  const scan = vi.fn<NonNullable<FuseFileSystem["scanTree"]>>(async (_ino, _entries, _depth, options) => {
    expect(options?.exclude).toEqual([bytes(".agents")]);
    return [{ path: bytes("visible"), type: "directory" as const }, { path: bytes(".agents/hidden"), type: "file" as const }];
  });
  home.scanTree = scan;
  const mounted = createMountFuseFileSystem([
    { path: "/", core: root, readOnly: false },
    { path: "/home/user", core: home, readOnly: false },
    { path: "/home/user/.agents/skills/.system", core: skills, readOnly: true },
  ]);
  const fs = createQuotaFuseFileSystem(mounted, { maxOpenFiles: 4, maxFileBytes: 1024 });
  const directory = await resolveFusePath(fs, "/home/user");
  try {
    expect(await fs.scanTree!(directory.ino, 4096, Infinity)).toEqual([
      { path: bytes("visible"), type: "directory" },
      { path: bytes(".agents"), type: "directory", fallback: true },
    ]);
    expect(scan).toHaveBeenCalledTimes(1);
    await expect(fs.scanTree!({} as never, 4096, Infinity)).rejects.toMatchObject({ code: "EBADF" });
  } finally {
    await directory.forget();
    await fs.destroy();
    await mounted.destroy();
    await Promise.all([root.destroy(), home.destroy(), skills.destroy()]);
  }
  await expect(fs.scanTree!(fs.root, 4096, Infinity)).rejects.toMatchObject({ code: "EBADF" });
});

test("tree scans are absent when backing filesystems do not support them", async () => {
  const backing = createMemoryFuseFileSystem();
  const mounted = createMountFuseFileSystem([{ path: "/", core: backing, readOnly: false }]);
  const fs = createQuotaFuseFileSystem(mounted, { maxOpenFiles: 4, maxFileBytes: 1024 });
  expect(mounted.scanTree).toBeUndefined();
  expect(fs.scanTree).toBeUndefined();
  await fs.destroy();
  await mounted.destroy();
  await backing.destroy();
});

test("quota destruction drains an admitted tree scan before closing its scope", async () => {
  const backing = createMemoryFuseFileSystem();
  let finish!: (entries: []) => void;
  let started!: () => void;
  const admitted = new Promise<void>(resolve => { started = resolve; });
  backing.scanTree = async () => {
    started();
    return new Promise<[]>(resolve => { finish = resolve; });
  };
  const fs = createQuotaFuseFileSystem(backing, { maxOpenFiles: 4, maxFileBytes: 1024 });
  const pending = fs.scanTree!(fs.root, 4096, Infinity);
  await admitted;
  let closed = false;
  const closing = fs.destroy().then(() => { closed = true; });
  await Promise.resolve();
  expect(closed).toBe(false);
  finish([]);
  await expect(pending).resolves.toEqual([]);
  await closing;
  expect(closed).toBe(true);
  await backing.destroy();
});

test("metadata scans preserve scoped options and qualify read-only mount attributes", async () => {
  const backing = createMemoryFuseFileSystem();
  const attr = await backing.getattr(backing.root);
  backing.scanTree = vi.fn(async (_ino, _entries, _depth, options) => {
    expect(Reflect.get(options!, "stat")).toBe(true);
    return [{ path: bytes("child"), type: "directory" as const, attr }];
  });
  const mounted = createMountFuseFileSystem([{ path: "/", core: backing, readOnly: true }]);
  const quota = createQuotaFuseFileSystem(mounted, { maxOpenFiles: 4 });
  const fs = scopeFuseFileSystem(quota, () => {}, new AbortController().signal);
  try {
    const rows = await fs.scanTree!(fs.root, 4096, Infinity, { stat: true });
    expect(Reflect.get(rows[0]!, "attr")).toMatchObject({ type: "directory", atomicPublication: false, treeCleanup: false });
    expect(backing.scanTree).toHaveBeenCalledTimes(1);
  } finally {
    await fs.destroy();
    await mounted.destroy();
    await backing.destroy();
  }
});

test("validated metadata trees reject partial metadata and preserve mount boundaries", async () => {
  const { readFuseTree } = await import("../src/fs/fuse-tree.js");
  const fs = createMemoryFuseFileSystem();
  const attr = await fs.getattr(fs.root);
  let rows: FuseTreeEntry[] = [
    { path: bytes("z/leaf"), type: "file" as const, attr: { type: "file" as const, size: 12n } },
    { path: bytes("z"), type: "directory" as const, attr },
    { path: bytes("a"), type: "directory" as const, fallback: true },
  ];
  fs.scanTree = async () => rows;
  try {
    const tree = await readFuseTree(fs, fs.root, "/", Infinity, { stat: true });
    expect(tree?.children.map(child => new TextDecoder().decode(child.name))).toEqual(["a", "z"]);
    expect(tree?.children[1]?.children[0]?.attr?.size).toBe(12n);
    rows = [{ path: bytes("z"), type: "directory" as const, fallback: false }];
    expect(await readFuseTree(fs, fs.root, "/", Infinity, { stat: true })).toBeUndefined();
    expect(await readFuseTree(fs, fs.root, "/", Infinity)).toBeDefined();
  } finally { await fs.destroy(); }
});
