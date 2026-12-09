import { mkdirFusePath } from "../src/fs/fuse-path-mutations.js";
import { expect, it, onTestFinished, vi } from "vitest";
import type { FuseFileSystem } from "../src/contracts/fuse.js";
import { readFuseDirectory, readFuseFile, writeFuseFile, openFuseFile } from "../src/fs/fuse-runtime.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createQuotaFuseFileSystem } from "../src/fs/quota/index.js";
import { objectPublicationFixture } from "./helpers/object-publication.js";
import { createMountFuseFileSystem } from "../src/fs/mount/index.js";
import { createOverlayFuseFileSystem } from "../src/fs/overlay/index.js";
import { createReadOnlyFuseFileSystem } from "../src/fs/readonly/index.js";
import { descriptorFileSystem } from "../../safe-bash/src/shell/descriptor-filesystem.js";
import { scopeFuseFileSystem } from "../src/fs/fuse-scoped.js";
import { FsError } from "../src/contracts/errors.js";
import { InputByteBudget } from "../../safe-bash-contracts/src/io.js";
import { createCommandArguments } from "../../safe-bash-contracts/src/command.js";

async function fixture() {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/file", Uint8Array.of(65, 66));
  const backing = fs;
  onTestFinished(() => backing.destroy());
  const read = vi.fn(async () => Uint8Array.of(65, 66));
  const fuse: FuseFileSystem = { ...backing, read };
  return { fs: fuse, fuse, read };
}

for (const wrapper of ["readonly", "quota"] as const) it(`${wrapper} safely compares retained inodes when the backend omits sameInode`, async () => {
  const memory = createMemoryFuseFileSystem();
  await writeFuseFile(memory, "/first", Uint8Array.of(1));
  await writeFuseFile(memory, "/second", Uint8Array.of(2));
  const backing = { ...memory };
  delete backing.sameInode;
  const fs = wrapper === "readonly" ? createReadOnlyFuseFileSystem(backing) : createQuotaFuseFileSystem(backing, { maxBytes: 10 });
  const first = await fs.lookup(fs.root, new TextEncoder().encode("first"));
  const second = await fs.lookup(fs.root, new TextEncoder().encode("second"));
  try {
    expect(await fs.sameInode!(first.ino, first.ino)).toBe(true);
    expect(await fs.sameInode!(first.ino, second.ino)).toBeUndefined();
    await expect(fs.sameInode!(first.ino, {} as typeof first.ino)).rejects.toMatchObject({ code: "EBADF" });
  } finally { await fs.forget(first.ino, 1); await fs.forget(second.ino, 1); await fs.destroy(); }
  await expect(fs.sameInode!(first.ino, second.ino)).rejects.toMatchObject({ code: "EBADF" });
});

it("does not expose unmetered native operations through a quota view", async () => {
  const { fs, fuse } = await fixture();
  const view = createQuotaFuseFileSystem((fs), { maxBytes: 1 });
  const core = view;
  expect(core).toBeDefined();
  expect(core).not.toBe(fuse);
  for (const operation of ["write", "append", "setattr", "create", "mkdir", "unlink", "rmdir", "rename", "link", "symlink", "publish"] as const) {
    expect(core[operation]).toBeTypeOf("function");
  }
  try {
    const entry = await core.lookup(core.root, new TextEncoder().encode("file"));
    const writable = await core.open(entry.ino, { access: "write" });
    await expect(core.write!(entry.ino, writable, 0n, Uint8Array.of(1, 2))).rejects.toMatchObject({ code: "ENOSPC" });
    await expect(core.append!(entry.ino, writable, Uint8Array.of(3))).rejects.toMatchObject({ code: "ENOSPC" });
    await expect(core.setattr!(entry.ino, { size: 1n }, writable)).resolves.toMatchObject({ size: 1n });
    await core.release(entry.ino, writable);
    const fh = await core.open(entry.ino);
    expect(await core.read(entry.ino, fh, 0n, 2)).toEqual(Uint8Array.of(65, 66));
    await core.flush!(entry.ino, fh);
    await core.fsync!(entry.ino, fh, false);
  } finally { await core.destroy(); }
});

it("does not admit backing handles around publication snapshots", async () => {
  const { fs, namespace } = await objectPublicationFixture();
  const raw = await openFuseFile(namespace, "/file", { flag: "r" });
  try {
    await expect(Promise.resolve().then(() => fs.read(raw.ino, raw.fh, 0n, 2))).rejects.toMatchObject({ code: "EBADF" });
    expect(await readFuseFile(fs, "/file")).toEqual(new TextEncoder().encode("original"));
  } finally { await raw.release(); }
});

it("routes the shell descriptor namespace around a frozen backing core", async () => {
  const fs = createMemoryFuseFileSystem();
  Object.freeze(fs);
  onTestFinished(() => fs.destroy());
  await mkdirFusePath(fs, "/dev", { recursive: true });
  await writeFuseFile(fs, "/dev/stdin", Uint8Array.of(88));
  const io = {
    stdin: (async function* () { yield Uint8Array.of(73); })(),
    stdout: { async write() {} }, stderr: { async write() {} },
  };
  const cleanupFailures: unknown[] = [];
  const view = descriptorFileSystem(fs, io, 10, () => { throw new FsError("EFBIG"); }, cleanupFailures);
  onTestFinished(async () => { await view.destroy(); expect(cleanupFailures).toEqual([]); });
  expect(await readFuseFile(view, "/dev/stdin", { maxBytes: 10 })).toEqual(Uint8Array.of(73));
  expect(view).not.toBe(fs);
});

it("qualifies mounted and overlay inode authority independently of their backing core", async () => {
  const { fs, fuse } = await fixture();
  const mount = createMountFuseFileSystem([{ path: "/", core: fs, readOnly: false }]);
  const core = mount;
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
  const overlay = createOverlayFuseFileSystem({ upper: createMemoryFuseFileSystem(), lower: fs });
  const overlayCore = overlay;
  expect(overlayCore).not.toBe(fuse);
  onTestFinished(() => overlayCore.destroy());
  const entry = await overlayCore.lookup(overlayCore.root, new TextEncoder().encode("file"));
  try {
    await expect(fuse.getattr(entry.ino)).rejects.toMatchObject({ code: "EBADF" });
    await expect(overlayCore.getattr(entry.ino)).resolves.toMatchObject({ type: "file", size: 2n });
  } finally { await overlayCore.forget(entry.ino, 1); }
});

it("retains the supplied inode authority through a creation-mode scope", async () => {
  const { fuse, read } = await fixture();
  const view = scopeFuseFileSystem(fuse, () => {}, new AbortController().signal, { creationMask: 0o077 });
  onTestFinished(() => view.destroy());
  const entry = await view.lookup(view.root, new TextEncoder().encode("file"));
  const fh = await view.open(entry.ino);
  expect(await view.read(entry.ino, fh, 0n, 2)).toEqual(Uint8Array.of(65, 66));
  expect(read).toHaveBeenCalledOnce();
});

it("charges native reads cumulatively with other command input and preserves the original core", async () => {
  const { fs, fuse, read } = await fixture();
  await writeFuseFile(fs, "/file", Uint8Array.of(67));
  const observed: number[] = [];
  const budget = new InputByteBudget(3, { maxBytes: 3, check(total) { observed.push(total); } });
  await expect(budget.run({
    command: "probe", args: createCommandArguments([]).args, cwd: "/", env: {}, fs: fuse,
    stdin: (async function* () { yield Uint8Array.of(67); })(), stdout: { async write() {} }, stderr: { async write() {} },
    signal: new AbortController().signal,
  }, async context => {
    const core = context.fs;
    expect(core).toBeDefined();
    expect(core).not.toBe(fuse);
    const { ino } = await core.lookup(core.root, new TextEncoder().encode("file"));
    const fh = await core.open(ino);
    expect(await core.read(ino, fh, 0n, 2)).toEqual(Uint8Array.of(65, 66));
    for await (const bytes of context.stdin) expect(bytes).toEqual(Uint8Array.of(67));
    await expect(core.read(ino, fh, 2n, 2)).rejects.toMatchObject({ code: "EFBIG" });
    await expect(core.read(ino, fh, 4n, 2)).rejects.toMatchObject({ code: "EFBIG" });
    expect(read).toHaveBeenCalledTimes(2);
    expect(fuse.read).toBe(read);
    return { exitCode: 0 };
  })).rejects.toMatchObject({ code: "EFBIG" });
  expect(observed).toEqual([2, 3]);
});
