import type { FuseFileSystem } from "../src/contracts/fuse.js";
import { expect, test, vi } from "vitest";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createMountFuseFileSystem } from "../src/fs/mount/fuse.js";
import { createQuotaFuseFileSystem } from "../src/fs/quota/fuse.js";
import { mkdirFusePath } from "../src/fs/fuse-path-mutations.js";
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
