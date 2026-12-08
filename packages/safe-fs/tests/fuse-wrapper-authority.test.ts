import { expect, it, onTestFinished, vi } from "vitest";
import type { FuseFileSystem } from "../src/contracts/fuse.js";
import { readFuseDirectory, readFuseFile } from "../src/fs/fuse-runtime.js";
import { MemoryFileSystem } from "../src/fs/memory/index.js";
import { withFileSystemQuota } from "../src/fs/quota/index.js";
import { withObjectFileDescriptors } from "../src/fs/object-publication/index.js";
import { MountFileSystem } from "../src/fs/mount/index.js";
import { OverlayFileSystem } from "../src/fs/overlay/index.js";
import { descriptorFileSystem } from "../../safe-bash/src/shell/descriptor-filesystem.js";
import { creationFileSystem } from "../../safe-bash/src/shell/umask.js";
import { FsError } from "../src/contracts/errors.js";
import { InputByteBudget } from "../../safe-bash-contracts/src/io.js";
import { createCommandArguments } from "../../safe-bash-contracts/src/command.js";

async function fixture() {
  const fs = new MemoryFileSystem();
  await fs.writeFile("/file", Uint8Array.of(65, 66));
  const backing = fs.fuse!;
  onTestFinished(() => backing.destroy());
  const read = vi.fn(async () => Uint8Array.of(65, 66));
  const fuse: FuseFileSystem = { ...backing, read };
  Object.defineProperty(fs, "fuse", { value: fuse, configurable: true });
  return { fs, fuse, read };
}

it("does not expose unmetered native operations through a quota view", async () => {
  const { fs, fuse } = await fixture();
  const view = withFileSystemQuota(fs, { maxBytes: 1 });
  await expect(view.writeFile("/file", Uint8Array.of(1, 2))).rejects.toMatchObject({ code: "ENOSPC" });
  const core = view.fuse!;
  expect(core).toBeDefined();
  expect(core).not.toBe(fuse);
  for (const operation of ["write", "append", "setattr", "create", "mkdir", "unlink", "rmdir", "rename", "link", "symlink", "publish"] as const) {
    expect(core[operation]).toBeUndefined();
  }
  try {
    const entry = await core.lookup(core.root, new TextEncoder().encode("file"));
    await expect(core.open(entry.ino, { access: "write" })).rejects.toMatchObject({ code: "ENOTSUP" });
    const fh = await core.open(entry.ino);
    expect(await core.read(entry.ino, fh, 0n, 2)).toEqual(Uint8Array.of(65, 66));
    await core.flush!(entry.ino, fh);
    await core.fsync!(entry.ino, fh, false);
  } finally { await core.destroy(); }
});

it("does not expose the backing core around a publication store's snapshots", async () => {
  const { fs } = await fixture();
  const view = withObjectFileDescriptors(fs, { async acquire() { return undefined; } });
  expect(Reflect.get(view, "fuse")).toBeUndefined();
});

it("routes the shell descriptor namespace around a frozen backing core", async () => {
  const fs = new MemoryFileSystem();
  Object.defineProperty(fs, "fuse", { value: fs.fuse, configurable: false });
  await fs.mkdir("/dev", { recursive: true });
  await fs.writeFile("/dev/stdin", Uint8Array.of(88));
  const io = {
    stdin: (async function* () { yield Uint8Array.of(73); })(),
    stdout: { async write() {} }, stderr: { async write() {} },
  };
  const view = descriptorFileSystem(fs, io, 10, () => { throw new FsError("EFBIG"); });
  expect(await readFuseFile(view.fuse!, "/dev/stdin", { maxBytes: 10 })).toEqual(Uint8Array.of(73));
  expect(view.fuse).not.toBe(fs.fuse);
});

it("qualifies the Mount core while an unmigrated Overlay keeps native authority hidden", async () => {
  const { fs, fuse } = await fixture();
  const mount = new MountFileSystem({ root: fs });
  const core = mount.fuse!;
  expect(core).toBeDefined();
  expect(core).not.toBe(fuse);
  try {
    expect((await readFuseDirectory(core, "/")).map(entry => new TextDecoder().decode(entry.name))).toEqual(["file"]);
    const entry = await core.lookup(core.root, new TextEncoder().encode("file"));
    try {
      await expect(fuse.getattr(entry.ino)).rejects.toMatchObject({ code: "EBADF" });
      await expect(core.getattr(entry.ino)).resolves.toMatchObject({ type: "file", size: 2n });
    } finally { await core.forget(entry.ino, 1); }
  } finally { await core.destroy(); }
  const overlay = new OverlayFileSystem({ upper: new MemoryFileSystem(), lower: fs });
  expect(Reflect.get(overlay, "fuse")).toBeUndefined();
});

it("keeps the current read-only inode surface through a creation-mode view", async () => {
  const { fs, fuse } = await fixture();
  expect(Reflect.get(creationFileSystem(fs, 0o077), "fuse")).toBe(fuse);
});

it("charges native reads cumulatively with other command input and preserves the original core", async () => {
  const { fs, fuse, read } = await fixture();
  await fs.writeFile("/file", Uint8Array.of(67));
  const observed: number[] = [];
  const budget = new InputByteBudget(3, { maxBytes: 3, check(total) { observed.push(total); } });
  await expect(budget.run({
    command: "probe", args: createCommandArguments([]).args, cwd: "/", env: {}, fs,
    stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write() {} },
    signal: new AbortController().signal,
  }, async context => {
    const core = Reflect.get(context.fs, "fuse") as FuseFileSystem;
    expect(core).toBeDefined();
    expect(core).not.toBe(fuse);
    const { ino } = await core.lookup(core.root, new TextEncoder().encode("file"));
    const fh = await core.open(ino);
    expect(await core.read(ino, fh, 0n, 2)).toEqual(Uint8Array.of(65, 66));
    expect(await context.fs.readFile("/file")).toEqual(Uint8Array.of(67));
    await expect(core.read(ino, fh, 2n, 2)).rejects.toMatchObject({ code: "EFBIG" });
    await expect(core.read(ino, fh, 4n, 2)).rejects.toMatchObject({ code: "EFBIG" });
    expect(read).toHaveBeenCalledTimes(2);
    expect(fuse.read).toBe(read);
    return { exitCode: 0 };
  })).rejects.toMatchObject({ code: "EFBIG" });
  expect(observed).toEqual([2, 3]);
});
