import { afterEach, expect, it, vi } from "vitest";
import { createDeviceFuseFileSystem } from "../src/fs/devices/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createReadOnlyFuseFileSystem } from "../src/fs/readonly/index.js";
import type { FuseFileSystem, FuseOpenOptions } from "../src/contracts/fuse.js";
import { FsError } from "../src/contracts/errors.js";
import { openFuseFile, readFuseDirectory, readFuseFile, resolveFusePath, statFusePath, writeFuseFile } from "../src/fs/fuse-runtime.js";
import { mkdirFusePath, setattrFusePath, symlinkFusePath } from "../src/fs/fuse-path-mutations.js";

const owned: FuseFileSystem[] = [];
afterEach(async () => { for (const fs of owned.splice(0).reverse()) await fs.destroy(); });
function fixture() {
  const memory = createMemoryFuseFileSystem(), view = createDeviceFuseFileSystem(memory);
  owned.push(memory, view);
  return { memory, view };
}

it("observes null-device EOF as ready through retained aliases", async () => {
  const { memory, view } = fixture();
  await symlinkFusePath(memory, "/dev/null", "/null-alias");
  for (const path of ["/dev/null", "/null-alias"]) {
    const file = await openFuseFile(view, path, { flag: "r" });
    try {
      expect(await view.probeRead!(file.ino, file.fh)).toBe("ready");
      expect(await view.read(file.ino, file.fh, 0n, 1)).toEqual(new Uint8Array());
      expect(await view.probeRead!(file.ino, file.fh)).toBe("ready");
    } finally { await file.release(); }
    await expect(view.probeRead!(file.ino, file.fh)).rejects.toMatchObject({ code: "EBADF" });
  }
});

for (const code of ["ENOENT", "ENOTDIR", "EACCES"] as const) it(`leaves final creation authority with the backend: ${code}`, async () => {
  const { memory, view } = fixture();
  const refusal = new FsError(code), create = vi.spyOn(memory, "create").mockRejectedValueOnce(refusal);
  await expect(openFuseFile(view, "/file", { flag: "w", access: "write" })).rejects.toMatchObject({ code, path: "/file" });
  expect(create).toHaveBeenCalledTimes(1);
  expect(create.mock.calls[0]![1]).toEqual(new TextEncoder().encode("file"));
  expect(await readFuseDirectory(memory, "/")).toEqual([]);
});

it("preserves missing-parent, ancestor and device traversal errors before creation", async () => {
  const { memory, view } = fixture();
  await writeFuseFile(memory, "/file", Uint8Array.of(9));
  await mkdirFusePath(memory, "/blocked");
  await setattrFusePath(memory, "/blocked", { mode: 0 });
  const create = vi.spyOn(memory, "create");
  for (const [path, code] of [["/missing/deep/file", "ENOENT"], ["/file/child", "ENOTDIR"], ["/blocked/child", "EACCES"], ["/missing/../dev/null", "ENOENT"]]) {
    await expect(openFuseFile(view, path!, { flag: "w" })).rejects.toMatchObject({ code });
  }
  expect(create).not.toHaveBeenCalled();
  expect(await readFuseFile(memory, "/file")).toEqual(Uint8Array.of(9));
  await expect(statFusePath(memory, "/missing")).rejects.toMatchObject({ code: "ENOENT" });
});

it("retains exclusive creation errors and device isolation", async () => {
  const { memory, view } = fixture();
  const file = await openFuseFile(view, "/file", { flag: "wx" });
  await file.release();
  await expect(openFuseFile(view, "/file", { flag: "wx" })).rejects.toMatchObject({ code: "EEXIST" });
  await symlinkFusePath(memory, "self", "/self");
  await expect(openFuseFile(view, "/self", { flag: "wx" })).rejects.toMatchObject({ code: "EEXIST" });
  const open = vi.spyOn(memory, "open"), create = vi.spyOn(memory, "create");
  const sink = await openFuseFile(view, "/dev/null", { flag: "w" });
  try { await view.write!(sink.ino, sink.fh, 0n, Uint8Array.of(4)); } finally { await sink.release(); }
  expect(open).not.toHaveBeenCalled(); expect(create).not.toHaveBeenCalled();
  await expect(statFusePath(memory, "/dev")).rejects.toMatchObject({ code: "ENOENT" });
});

for (const reason of [false, new FsError("ENOENT")]) it(`preserves cancellation during native creation admission: ${String(reason)}`, async () => {
  const { memory, view } = fixture();
  const create = vi.spyOn(memory, "create"), lookup = vi.spyOn(memory, "lookup");
  await expect(openFuseFile(view, "/file", { flag: "w", signal: AbortSignal.abort(reason) })).rejects.toBe(reason);
  expect(create).not.toHaveBeenCalled(); expect(lookup).not.toHaveBeenCalled();
  const controller = new AbortController();
  lookup.mockImplementationOnce(async () => { controller.abort(reason); throw new FsError("ENOENT"); });
  await expect(openFuseFile(view, "/file", { flag: "w", signal: controller.signal })).rejects.toBe(reason);
  expect(create).not.toHaveBeenCalled();
  expect(await readFuseDirectory(memory, "/")).toEqual([]);
});

for (const access of ["read", "write", "readwrite"] as const) it(`opens null handles with ${access} access without retaining bytes`, async () => {
  const { memory, view } = fixture();
  await mkdirFusePath(memory, "/dev");
  await writeFuseFile(memory, "/dev/null", Uint8Array.of(42));
  const file = await openFuseFile(view, "/dev/null", { flag: "r", access });
  try {
    expect(await view.getattr(file.ino, file.fh)).toMatchObject({ type: "character", mode: 0o020666, size: 0n });
    expect(await view.getattr(file.ino, file.fh)).toEqual(await statFusePath(view, "/dev/null"));
    const bytes = Uint8Array.of(7, 8, 9);
    for (const position of [0n, 100n]) {
      if (access !== "write") expect(await view.read(file.ino, file.fh, position, 3)).toEqual(new Uint8Array());
      else await expect(view.read(file.ino, file.fh, position, 3)).rejects.toMatchObject({ code: "EBADF" });
      if (access !== "read") expect(await view.write!(file.ino, file.fh, position, bytes)).toBe(3);
      else await expect(view.write!(file.ino, file.fh, position, bytes)).rejects.toMatchObject({ code: "EBADF" });
      expect(bytes).toEqual(Uint8Array.of(7, 8, 9));
    }
    expect(await view.seekEnd!(file.ino, file.fh)).toBe(0n);
    expect((await view.getattr(file.ino, file.fh)).size).toBe(0n);
  } finally { await file.release(); }
  await file.release();
  await expect(view.getattr(file.ino, file.fh)).rejects.toMatchObject({ code: "EBADF" });
  expect(await readFuseFile(memory, "/dev/null")).toEqual(Uint8Array.of(42));
});

it("admits truncating opens without permitting device resizing or synchronization", async () => {
  const { view } = fixture();
  await expect(openFuseFile(view, "/dev/null", { flag: "wx" })).rejects.toMatchObject({ code: "EEXIST" });
  await expect(openFuseFile(view, "/dev", { flag: "r" })).rejects.toMatchObject({ code: "EISDIR" });
  for (const flag of ["r", "w", "a"] as const) {
    const file = await openFuseFile(view, "/dev/null", { flag, access: "readwrite" });
    try {
      expect(await view.fileInfo!(file.ino, file.fh)).toEqual({ seekable: true, appendPosition: false });
      expect(await view.write!(file.ino, file.fh, 0n, new Uint8Array())).toBe(0);
      expect(await view.write!(file.ino, file.fh, 500n, Uint8Array.of(1))).toBe(1);
      await expect(view.setattr!(file.ino, { size: 0n }, file.fh)).rejects.toMatchObject({ code: "EINVAL" });
      await expect(view.fsync!(file.ino, file.fh, false)).rejects.toMatchObject({ code: "ENOTSUP" });
    } finally { await file.release(); }
  }
});

it("retains handle admission, position validation and cancellation semantics", async () => {
  const { view } = fixture();
  const entry = await resolveFusePath(view, "/dev/null");
  try {
    await expect(view.open(entry.ino, { access: "invalid", special: "character" } as unknown as FuseOpenOptions)).rejects.toMatchObject({ code: "EINVAL" });
  } finally { await entry.forget(); }
  await expect(openFuseFile(view, "/dev/null", { flag: "w", synchronization: "all" })).rejects.toMatchObject({ code: "ENOTSUP" });
  const file = await openFuseFile(view, "/dev/null", { flag: "r", access: "readwrite" });
  try {
    for (const position of [-1n, 0.5 as unknown as bigint, 1n << 63n]) {
      await expect(view.read(file.ino, file.fh, position, 1)).rejects.toMatchObject({ code: "EINVAL" });
      await expect(view.write!(file.ino, file.fh, position, new Uint8Array(1))).rejects.toMatchObject({ code: "EINVAL" });
    }
    for (const reason of [false, null]) {
      const signal = AbortSignal.abort(reason);
      await expect(openFuseFile(view, "/dev/null", { flag: "r", signal })).rejects.toBe(reason);
      await expect(view.read(file.ino, file.fh, 0n, 1, { signal })).rejects.toBe(reason);
      await expect(view.write!(file.ino, file.fh, 0n, new Uint8Array(1), { signal })).rejects.toBe(reason);
      const controller = new AbortController();
      const opening = openFuseFile(view, "/dev/null", { flag: "r", signal: controller.signal });
      controller.abort(reason);
      await expect(opening).rejects.toBe(reason);
    }
  } finally { await file.release(); }
});

it("resolves null aliases and preserves read-only wrapper ordering", async () => {
  const memory = createMemoryFuseFileSystem();
  await symlinkFusePath(memory, "/dev/null", "/alias");
  const backing = createReadOnlyFuseFileSystem(memory), view = createDeviceFuseFileSystem(backing), readonly = createReadOnlyFuseFileSystem(view);
  owned.push(memory, backing, view, readonly);
  for (const path of ["/dev/null", "/dev/./null", "/alias"]) {
    const file = await openFuseFile(view, path, { flag: "w" });
    try { expect(await view.write!(file.ino, file.fh, 0n, Uint8Array.of(1))).toBe(1); }
    finally { await file.release(); }
  }
  await expect(openFuseFile(view, "/dev/null/", { flag: "r" })).rejects.toMatchObject({ code: "ENOTDIR" });
  await expect(openFuseFile(readonly, "/dev/null", { flag: "w" })).rejects.toMatchObject({ code: "EROFS" });
});

