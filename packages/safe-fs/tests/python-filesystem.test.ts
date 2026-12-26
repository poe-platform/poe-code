import { writeFuseFile, readFuseFile, statFusePath, readlinkFusePath, readFuseDirectory, openFuseFile } from "../src/fs/fuse-runtime.js";
import { mkdirFusePath, removeFusePath, renameFusePath, linkFusePath, symlinkFusePath } from "../src/fs/fuse-path-mutations.js";
import { describe, expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createReadOnlyFuseFileSystem } from "../src/fs/readonly/index.js";
import { createMountFuseFileSystem } from "../src/fs/mount/index.js";
import type { FuseEntry } from "../src/contracts/fuse.js";
import { PythonFileSystem, PythonStatTranslator, translatePythonOpenFlags } from "../src/python/index.js";

const bytes = (text: string) => new TextEncoder().encode(text);

it.each(["utimes", "lutimes"])("stores exact bigint Python %s timestamps through directory-relative requests", async op => {
  const fs = createMemoryFuseFileSystem();
  const service = new PythonFileSystem(fs, { cwd: '/' });
  try {
    await mkdirFusePath(fs, '/work');
    await writeFuseFile(fs, '/work/file', bytes('content'));
    await symlinkFusePath(fs, 'file', '/work/link');
    const directory = await service.dispatch({ op: 'directoryOpen', args: ['/work'] });
    const targetBefore = await statFusePath(fs, '/work/file');
    await service.dispatch({ op, args: ['link', 1700000200123456789n, 1700000300987000000n], directory });
    const selected = op === 'utimes' ? 'stat' : 'lstat';
    expect(await service.dispatch({ op: selected, args: ['link'], directory })).toMatchObject({
      attr: { atimeNs: 1700000200123456789n, mtimeNs: 1700000300987000000n },
    });
    await service.dispatch({ op, args: ['link', null, -123456789n], directory });
    expect(await service.dispatch({ op: selected, args: ['link'], directory })).toMatchObject({
      attr: { atimeNs: 1700000200123456789n, mtimeNs: -123456789n },
    });
    if (op === 'lutimes') expect(await statFusePath(fs, '/work/file')).toEqual(targetBefore);
    await service.dispatch({ op, args: ['link', 1234.5, null], directory });
    expect(await service.dispatch({ op: selected, args: ['link'], directory })).toMatchObject({
      attr: { atimeNs: 1234500000n, mtimeNs: -123456789n },
    });
    for (const invalid of ['1700000200123456789', {}, true]) {
      await expect(service.dispatch({ op, args: ['link', invalid, null], directory })).rejects.toMatchObject({ code: 'EINVAL' });
    }
  } finally { await service.close(); await fs.destroy(); }
});

it.each([
  [null, 1704164646000], [1234, null], [null, null], [1234, 5678],
  [null, -1001.25], [-2000.5, null], [-2000.5, -1001.25], [0, 0],
])("updates Python timestamps %s / %s without replacing omitted fields", async (atime, mtime) => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, '/file', bytes('content'));
  const entry = await fs.lookup(fs.root, bytes('file'));
  const initial = { atimeNs: -123456789n, mtimeNs: 987654321n };
  await fs.setattr!(entry.ino, initial);
  await fs.forget(entry.ino, 1);
  const before = await statFusePath(fs, '/file');
  const setattr = vi.spyOn(fs, 'setattr');
  const service = new PythonFileSystem(fs, { cwd: '/' });
  try {
    expect(await service.dispatch({ op: 'utimes', args: ['/file', atime, mtime] })).toBeUndefined();
    const after = await statFusePath(fs, '/file');
    expect(after).toMatchObject({
      atimeNs: atime === null ? initial.atimeNs : BigInt(atime * 1e6),
      mtimeNs: mtime === null ? initial.mtimeNs : BigInt(mtime * 1e6),
    });
    if (atime === null && mtime === null) {
      expect(setattr).not.toHaveBeenCalled();
      expect(after).toEqual(before);
      await expect(service.dispatch({ op: 'utimes', args: ['/missing', null, null] })).resolves.toBeUndefined();
    } else {
      expect(setattr).toHaveBeenCalledOnce();
      expect(setattr.mock.calls[0]![1]).toEqual({
        ...(atime === null ? {} : { atimeNs: BigInt(atime * 1e6) }),
        ...(mtime === null ? {} : { mtimeNs: BigInt(mtime * 1e6) }),
      });
    }
  } finally { await service.close(); await fs.destroy(); }
});

it.each(['file', 'directory', 'missing'])("updates Python link timestamps without touching its %s target", async type => {
  const fs = createMemoryFuseFileSystem();
  if (type === 'file') await writeFuseFile(fs, '/target', bytes('content'));
  if (type === 'directory') await mkdirFusePath(fs, '/target');
  await symlinkFusePath(fs, 'target', '/link');
  const targetBefore = type === 'missing' ? undefined : await statFusePath(fs, '/target');
  const service = new PythonFileSystem(fs, { cwd: '/' });
  try {
    await service.dispatch({ op: 'lutimes', args: ['/link', 1700000200000, 1700000300000] });
    const link = await service.dispatch({ op: 'lstat', args: ['/link'] }) as FuseEntry;
    expect(link.attr).toMatchObject({ type: 'symlink', atimeNs: 1700000200000000000n, mtimeNs: 1700000300000000000n });
    await service.dispatch({ op: 'lutimes', args: ['/link', null, 1700000400000] });
    expect(await service.dispatch({ op: 'lstat', args: ['/link'] })).toMatchObject({
      attr: { atimeNs: link.attr.atimeNs, mtimeNs: 1700000400000000000n },
    });
    expect(await readlinkFusePath(fs, '/link')).toBe('target');
    if (targetBefore) expect(await statFusePath(fs, '/target')).toEqual(targetBefore);
    else await expect(statFusePath(fs, '/target')).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(service.dispatch({ op: 'lutimes', args: ['/absent', 0, 0] })).rejects.toMatchObject({ code: 'ENOENT' });
    if (type === 'file') expect(await readFuseFile(fs, '/target')).toEqual(bytes('content'));
  } finally { await service.close(); await fs.destroy(); }
});

it.each(["utimes", "lutimes"])("keeps partial Python %s updates on the retained inode across path replacement", async op => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, '/file', bytes('original'));
  const before = await statFusePath(fs, '/file');
  const setattr = fs.setattr!.bind(fs);
  vi.spyOn(fs, 'setattr').mockImplementationOnce(async (...args) => {
    await renameFusePath(fs, '/file', '/original');
    await writeFuseFile(fs, '/file', bytes('replacement'));
    return setattr(...args);
  });
  const service = new PythonFileSystem(fs, { cwd: '/' });
  try {
    await service.dispatch({ op, args: ['/file', null, -1001] });
    expect(await statFusePath(fs, '/original')).toMatchObject({ atimeNs: before.atimeNs, mtimeNs: -1001000000n });
    expect((await statFusePath(fs, '/file')).mtimeNs).not.toBe(-1001000000n);
  } finally { await service.close(); await fs.destroy(); }
});

it.each(["utimes", "lutimes"])("retains read-only authorization for partial Python %s updates", async op => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, '/file', bytes('content'));
  const before = await statFusePath(fs, '/file');
  const service = new PythonFileSystem(createReadOnlyFuseFileSystem(fs), { cwd: '/' });
  try {
    for (const times of [[null, 1234], [5678, null]]) {
      await expect(service.dispatch({ op, args: ['/file', ...times] })).rejects.toMatchObject({ code: 'EROFS' });
    }
    expect(await statFusePath(fs, '/file')).toEqual(before);
  } finally { await service.close(); await fs.destroy(); }
});

it("returns empty Python replies after changing file metadata", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, '/file', bytes('content'));
  const service = new PythonFileSystem(fs, { cwd: '/' });
  try {
    expect(await service.dispatch({ op: 'chmod', args: ['/file', 0o755] })).toBeUndefined();
    expect((await statFusePath(fs, '/file')).mode).toBe(0o100755);
    expect(await service.dispatch({ op: 'chmod', args: ['/file', 0o100750] })).toBeUndefined();
    expect((await statFusePath(fs, '/file')).mode).toBe(0o100750);
    for (const mode of [NaN, Infinity, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
      await expect(service.dispatch({ op: 'chmod', args: ['/file', mode] })).rejects.toMatchObject({ code: 'EINVAL' });
    }
    expect((await statFusePath(fs, '/file')).mode).toBe(0o100750);
    expect(await service.dispatch({ op: 'truncate', args: ['/file', 3] })).toBeUndefined();
    expect(await readFuseFile(fs, '/file')).toEqual(bytes('con'));
    expect(await service.dispatch({ op: 'utimes', args: ['/file', 1234, 5678] })).toBeUndefined();
    expect(await statFusePath(fs, '/file')).toMatchObject({ atimeNs: 1234000000n, mtimeNs: 5678000000n });
  } finally { await service.close(); await fs.destroy(); }
});
it("opens Python temporary files anonymously and retires their native storage", async () => {
  const fs = createMemoryFuseFileSystem({ maxRetainedBytes: 64 });
  await mkdirFusePath(fs, '/work');
  const release = vi.spyOn(fs, 'release');
  const service = new PythonFileSystem(fs, { cwd: '/work' });
  try {
    // tempfile.TemporaryFile: O_TMPFILE | O_DIRECTORY | O_NOFOLLOW | O_EXCL | O_RDWR | O_CLOEXEC | O_LARGEFILE.
    const fd = await service.dispatch({ op: 'open', args: ['/work', 4948098, 0o600] }) as number;
    expect(await service.dispatch({ op: 'write', args: [fd, bytes('private'), null] })).toBe(7);
    expect(await service.dispatch({ op: 'read', args: [fd, 7, 0] })).toEqual(bytes('private'));
    expect(await service.dispatch({ op: 'fstat', args: [fd] })).toMatchObject({ attr: { nlink: 0n, size: 7n, mode: 0o100600 } });
    expect(await readFuseDirectory(fs, '/work')).toEqual([]);
    await service.dispatch({ op: 'close', args: [fd] });
    expect(release).toHaveBeenCalledOnce();
    const [ino, fh] = release.mock.calls[0]!;
    await expect(fs.getattr(ino, fh)).rejects.toMatchObject({ code: 'EBADF' });
    await expect(service.dispatch({ op: 'open', args: ['/work', 0x410000] })).rejects.toMatchObject({ code: 'EINVAL' });
    await symlinkFusePath(fs, '/work', '/alias');
    await expect(service.dispatch({ op: 'open', args: ['/alias', 4948098] })).rejects.toMatchObject({ code: 'ENOTDIR' });
  } finally { await service.close(); await fs.destroy(); }
});
it("preserves write-only access for anonymous Python files", async () => {
  const fs = createMemoryFuseFileSystem();
  const service = new PythonFileSystem(fs, { cwd: '/' });
  try {
    const fd = await service.dispatch({ op: 'open', args: ['/', 0x410001] }) as number;
    await service.dispatch({ op: 'write', args: [fd, bytes('private'), null] });
    await expect(service.dispatch({ op: 'read', args: [fd, 1, 0] })).rejects.toMatchObject({ code: 'EBADF' });
  } finally { await service.close(); await fs.destroy(); }
});
it("retires anonymous files acquired after Python cancellation", async () => {
  const fs = createMemoryFuseFileSystem();
  const controller = new AbortController();
  const create = fs.createAnonymous!.bind(fs);
  let retained!: Awaited<ReturnType<typeof create>>;
  vi.spyOn(fs, 'createAnonymous').mockImplementation(async (...args) => {
    retained = await create(...args);
    controller.abort(false);
    return retained;
  });
  const service = new PythonFileSystem(fs, { cwd: '/', signal: controller.signal });
  try {
    await expect(service.dispatch({ op: 'open', args: ['/', 0x410002] })).rejects.toBe(false);
    await expect(fs.getattr(retained.ino, retained.fh)).rejects.toMatchObject({ code: 'EBADF' });
  } finally { await service.close(); await fs.destroy(); }
});
it("keeps Python metadata identity stable across repeated stat and hardlinks", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/file", bytes("data"));
  await linkFusePath(fs, "/file", "/alias");
  const service = new PythonFileSystem(fs, { cwd: "/" });
  const metadata = new PythonStatTranslator();
  try {
    const stat = async (path: string) => metadata.translate(await service.dispatch({ op: "stat", args: [path] }) as FuseEntry);
    const first = await stat("/file");
    expect(await stat("/file")).toEqual(first);
    expect(await stat("/alias")).toEqual(first);
    await removeFusePath(fs, "/file");
    await writeFuseFile(fs, "/file", bytes("data"));
    expect((await stat("/file")).ino).not.toBe(first.ino);
  } finally { await service.close(); }
});
it.each([undefined, Infinity])("allows transfers beyond 64 KiB with limit %s", async maxTransferBytes => {
  const fs = createMemoryFuseFileSystem();
  const data = new Uint8Array(65537).fill(42);
  await writeFuseFile(fs, "/data", data);
  const service = new PythonFileSystem( fs, { cwd: "/", maxOpenFiles: Infinity, maxDirectoryEntries: Infinity, ...(maxTransferBytes === undefined ? {} : { maxTransferBytes }) });
  try {
    const handle = await service.dispatch({ op: "open", args: ["/data", 2] });
    expect(await service.dispatch({ op: "readdir", args: ["/"] })).toHaveLength(1);
    expect(await service.dispatch({ op: "read", args: [handle, data.length, 0] })).toEqual(data);
    expect(await service.dispatch({ op: "write", args: [handle, Array.from(data), 0] })).toBe(data.length);
  } finally { await service.close(); }
});
it("enforces Python directory admission when a backend returns more than requested", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/first", bytes("a"));
  await writeFuseFile(fs, "/second", bytes("b"));
  const entries = (await readFuseDirectory(fs, "/")).map(entry => ({ name: new TextDecoder().decode(entry.name), type: entry.type }));
  const list = vi.spyOn(fs, "readdir");
  const bounded = new PythonFileSystem( fs, { cwd: "/", maxDirectoryEntries: 1 });
  const exact = new PythonFileSystem( fs, { cwd: "/", maxDirectoryEntries: 2 });
  try {
    await expect(bounded.dispatch({ op: "readdir", args: ["/"] })).rejects.toMatchObject({ code: "EFBIG" });
    expect(list).toHaveBeenCalled();
    expect(await exact.dispatch({ op: "readdir", args: ["/"] })).toEqual(entries);
    expect(await readFuseFile(fs, "/first")).toEqual(bytes("a"));
  } finally { await Promise.all([bounded.close(), exact.close()]); }
});
it("preserves cancellation precedence over an oversized Python directory reply", async () => {
  const fs = createMemoryFuseFileSystem();
  const controller = new AbortController();
  vi.spyOn(fs, "readdir").mockImplementation(async () => {
    controller.abort(false);
    return { entries: [{ name: bytes("first"), type: "file", nextOffset: 1n }, { name: bytes("second"), type: "file", nextOffset: 2n }], eof: true };
  });
  const service = new PythonFileSystem( fs, { cwd: "/", maxDirectoryEntries: 1, signal: controller.signal });
  try {
    await expect(service.dispatch({ op: "readdir", args: ["/"] })).rejects.toBe(false);
  } finally { await service.close(); }
});

it("permits descriptor release after cancellation without reopening content operations", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/file", bytes("data"));
  const closed = vi.spyOn(fs, "release");
  const controller = new AbortController();
  const service = new PythonFileSystem( fs, { cwd: "/", signal: controller.signal });
  const descriptor = await service.dispatch({ op: "open", args: ["/file", 0] });
  controller.abort(false);
  try {
    await expect(service.dispatch({ op: "read", args: [descriptor, 1, 0] })).rejects.toBe(false);
    await expect(service.dispatch({ op: "close", args: [descriptor] })).resolves.toBeUndefined();
    expect(closed).toHaveBeenCalledTimes(1);
  } finally { await service.close(); }
  expect(closed).toHaveBeenCalledTimes(1);
  await expect(service.dispatch({ op: "close", args: [descriptor] })).rejects.toMatchObject({ code: "EBADF" });
});
it("preserves read-only rmdir errors through mounted canonical Python filesystems", async () => {
  const storage = createMemoryFuseFileSystem();
  await mkdirFusePath(storage, "/empty");
  const readonly = createReadOnlyFuseFileSystem(storage);
  const views = [
    { fs: readonly, path: "/empty" },
    { fs: createMountFuseFileSystem([{ path: "/", core: createMemoryFuseFileSystem(), readOnly: false }, { path: "/protected", core: readonly, readOnly: true }]), path: "/protected/empty" },
  ];
  for (const { fs, path } of views) {
    const service = new PythonFileSystem( fs, { cwd: "/" });
    try {
      await expect(service.dispatch({ op: "rmdir", args: [path] })).rejects.toMatchObject({ code: "EROFS" });
      expect(await statFusePath(storage, "/empty")).toMatchObject({ type: "directory" });
    } finally { await service.close(); }
  }
});
it("refuses snapshot-only directory removal without delegating from Python", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/empty");
  const remove = vi.spyOn(fs, "rmdir");
  Object.assign(fs, { rmdir: undefined });
  const service = new PythonFileSystem( fs, { cwd: "/" });
  try {
    await expect(service.dispatch({ op: "rmdir", args: ["/empty"] })).rejects.toMatchObject({ code: "ENOTSUP" });
    expect(remove).not.toHaveBeenCalled();
    expect(await statFusePath(fs, "/empty")).toMatchObject({ type: "directory" });
  } finally { await service.close(); }
});
describe("Python canonical filesystem service", () => {
  it("retains descriptor identity across rename, unlink and path replacement", async () => {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/work");
    await writeFuseFile(fs, "/work/file", bytes("abcdef"));
    const service = new PythonFileSystem( fs, { cwd: "/work" });
    const fd = await service.dispatch({ op: "open", args: ["file", 2] }) as number;
    const before = await service.dispatch({ op: "fstat", args: [fd] }) as FuseEntry;
    await renameFusePath(fs, "/work/file", "/work/moved");
    await removeFusePath(fs, "/work/moved");
    await writeFuseFile(fs, "/work/file", bytes("replacement"));
    expect(await service.dispatch({ op: "read", args: [fd, 3, 2] })).toEqual(bytes("cde"));
    await service.dispatch({ op: "ftruncate", args: [fd, 2] });
    expect(await service.dispatch({ op: "fstat", args: [fd] })).toMatchObject({ ino: before.ino, attr: { size: 2n, nlink: 0n } });
    expect(await readFuseFile(fs, "/work/file")).toEqual(bytes("replacement"));
    await service.close();
    await expect(service.dispatch({ op: "fstat", args: [fd] })).rejects.toMatchObject({ code: "EBADF" });
  });
  it("passes exclusive and append acquisition atomically and refuses unsupported flags", async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/file", bytes("a"));
    await symlinkFusePath(fs, "/missing", "/link");
    const service = new PythonFileSystem( fs, { cwd: "/" });
    for (const path of ["/file", "/link"]) await expect(service.dispatch({ op: "open", args: [path, 64 | 128 | 131072 | 1] })).rejects.toMatchObject({ code: "EEXIST" });
    const fd = await service.dispatch({ op: "open", args: ["file", 1024 | 1] }) as number;
    expect(await service.dispatch({ op: "write", args: [fd, bytes("b"), null] })).toBe(1);
    expect(await readFuseFile(fs, "/file")).toEqual(bytes("ab"));
    expect(() => translatePythonOpenFlags(2048)).toThrowError(expect.objectContaining({ code: "ENOTSUP" }));
    await service.close();
  });
  it("honors O_NOFOLLOW on ordinary opens without following or truncating final symlinks", async () => {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/directory");
    await writeFuseFile(fs, "/directory/file", bytes("retained"));
    await symlinkFusePath(fs, "/directory", "/parent");
    await symlinkFusePath(fs, "/directory/file", "/link");
    await symlinkFusePath(fs, "/missing", "/dangling");
    const service = new PythonFileSystem(fs, { cwd: "/" });
    try {
      const fd = await service.dispatch({ op: "open", args: ["/parent/file", 131072] }) as number;
      expect(await service.dispatch({ op: "read", args: [fd, 8, 0] })).toEqual(bytes("retained"));
      await service.dispatch({ op: "close", args: [fd] });
      for (const path of ["/link", "/dangling"]) {
        for (const flags of [131072, 131072 | 2 | 64 | 512]) {
          await expect(service.dispatch({ op: "open", args: [path, flags] })).rejects.toMatchObject({ code: "ELOOP" });
        }
      }
      const created = await service.dispatch({ op: "open", args: ["/created", 131072 | 2 | 64] }) as number;
      await service.dispatch({ op: "write", args: [created, bytes("new"), 0] });
      await service.dispatch({ op: "close", args: [created] });
      expect(await readFuseFile(fs, "/created")).toEqual(bytes("new"));
      expect(await readFuseFile(fs, "/directory/file")).toEqual(bytes("retained"));
      await expect(statFusePath(fs, "/missing")).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      await service.close();
      await fs.destroy();
    }
  });
  it("refuses oversized transfers before backend work and preserves read-only errors", async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/file", bytes("abcdef"));
    const service = new PythonFileSystem( createReadOnlyFuseFileSystem(fs), { cwd: "/", maxTransferBytes: 3 });
    await expect(service.dispatch({ op: "open", args: ["file", 1] })).rejects.toMatchObject({ code: "EROFS" });
    const fd = await service.dispatch({ op: "open", args: ["file", 0] }) as number;
    await expect(service.dispatch({ op: "read", args: [fd, 4, 0] })).rejects.toMatchObject({ code: "EFBIG" });
    expect(await service.dispatch({ op: "read", args: [fd, 3, 1] })).toEqual(bytes("bcd"));
    await service.close();
  });
  it("closes late acquisitions when shutdown begins and drains delayed work", async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/file", bytes("a"));
    const core = fs;
    const close = vi.spyOn(core, "release");
    const open = core.open.bind(core);
    let release!: () => void;
    let entered!: () => void;
    const started = new Promise<void>(resolve => { entered = resolve; });
    const gate = new Promise<void>(resolve => { release = resolve; });
    vi.spyOn(core, "open").mockImplementation(async (...args) => { const fh = await open(...args); entered(); await gate; return fh; });
    const service = new PythonFileSystem( fs, { cwd: "/" });
    const pending = service.dispatch({ op: "open", args: ["file", 0] });
    const rejected = expect(pending).rejects.toMatchObject({ code: "ECANCELED" });
    await started;
    const closing = service.close();
    release();
    await rejected;
    await closing;
    expect(close).toHaveBeenCalledTimes(1);
  });
});

it("preserves canonical partial I/O, sequential positions and errors without replay", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/file", bytes("abcdef"));
  const core = fs;
  const read = core.read.bind(core);
  const write = core.write!.bind(core);
  vi.spyOn(core, "read").mockImplementation((ino, fh, position, size, options) => read(ino, fh, position, Math.min(size, 2), options));
  vi.spyOn(core, "write").mockImplementation((ino, fh, position, bytes, options) => write(ino, fh, position, bytes.subarray(0, 1), options));
  const service = new PythonFileSystem(core, { cwd: "/" });
  const id = await service.dispatch({ op: "open", args: ["file", 2] }) as number;
  expect(await service.dispatch({ op: "read", args: [id, 6, null] })).toEqual(bytes("ab"));
  expect(await service.dispatch({ op: "position", args: [id] })).toBe(2);
  expect(await service.dispatch({ op: "write", args: [id, bytes("XYZ"), null] })).toBe(1);
  expect(await service.dispatch({ op: "position", args: [id] })).toBe(3);
  expect(await readFuseFile(fs, "/file")).toEqual(bytes("abXdef"));
  await expect(service.dispatch({ op: "read", args: [id, 1, -1] })).rejects.toMatchObject({ code: "EINVAL" });
  await service.dispatch({ op: "close", args: [id] });
  await expect(service.dispatch({ op: "read", args: [id, 1, 0] })).rejects.toMatchObject({ code: "EBADF" });
  await service.close();
});

it("propagates exact abort reasons to delayed backends and drains on close", async () => {
  const fs = createMemoryFuseFileSystem();
  const controller = new AbortController();
  let entered!: () => void;
  const started = new Promise<void>(resolve => { entered = resolve; });
  vi.spyOn(fs, "lookup").mockImplementation(async (_parent, _name, options) => {
    entered();
    return new Promise((_resolve, reject) => {
      options!.signal!.addEventListener("abort", () => reject(options!.signal!.reason), { once: true });
    });
  });
  const service = new PythonFileSystem( fs, { cwd: "/", signal: controller.signal });
  const pending = service.dispatch({ op: "stat", args: ["/file"] });
  const assertion = expect(pending).rejects.toBe(false);
  await started;
  controller.abort(false);
  await assertion;
  await service.close();
});

it("retains quota accounting for unlinked open files", async () => {
  const fs = createMemoryFuseFileSystem({ maxBytes: 3 });
  await writeFuseFile(fs, "/file", bytes("abc"));
  const service = new PythonFileSystem( fs, { cwd: "/" });
  const id = await service.dispatch({ op: "open", args: ["/file", 2] }) as number;
  await service.dispatch({ op: "rm", args: ["/file"] });
  await expect(writeFuseFile(fs, "/other", bytes("d"))).rejects.toMatchObject({ code: "ENOSPC" });
  await service.dispatch({ op: "ftruncate", args: [id, 2] });
  await writeFuseFile(fs, "/other", bytes("d"));
  await service.close();
  await writeFuseFile(fs, "/third", bytes("ab"));
});

it("rejects sparse and accessor byte requests before invoking untrusted getters or writing", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/file", bytes("safe"));
  const service = new PythonFileSystem( fs, { cwd: "/" });
  const id = await service.dispatch({ op: "open", args: ["/file", 1] }) as number;
  await expect(service.dispatch({ op: "write", args: [id, new Array(2), 0] })).rejects.toMatchObject({ code: "EINVAL" });
  const getter = vi.fn(() => 0);
  const payload: number[] = [1];
  Object.defineProperty(payload, "0", { get: getter });
  await expect(service.dispatch({ op: "write", args: [id, payload, 0] })).rejects.toMatchObject({ code: "EINVAL" });
  expect(getter).not.toHaveBeenCalled();
  expect(await readFuseFile(fs, "/file")).toEqual(bytes("safe"));
  await service.close();
});

it("shares one close completion when cooperative abort callbacks reenter cleanup", async () => {
  const fs = createMemoryFuseFileSystem();
  let reentrant: Promise<void> | undefined;
  let entered!: () => void;
  const started = new Promise<void>(resolve => { entered = resolve; });
  vi.spyOn(fs, "lookup").mockImplementation(async (_parent, _name, options) => new Promise((_resolve, reject) => {
    entered();
    options!.signal!.addEventListener("abort", () => {
      reentrant = service.close();
      reject(options!.signal!.reason);
    }, { once: true });
  }));
  const service = new PythonFileSystem( fs, { cwd: "/" });
  const pending = service.dispatch({ op: "stat", args: ["/file"] });
  const assertion = expect(pending).rejects.toMatchObject({ code: "ECANCELED" });
  await started;
  const closing = service.close();
  expect(reentrant).toBe(closing);
  await assertion;
  await closing;
});

it("preserves symlink-sensitive caller cwd components for authoritative resolution", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work");
  await mkdirFusePath(fs, "/deep/nested", { recursive: true });
  await symlinkFusePath(fs, "/deep/nested", "/work/link");
  await writeFuseFile(fs, "/deep/file", bytes("canonical"));
  await writeFuseFile(fs, "/work/file", bytes("lexical"));
  const service = new PythonFileSystem( fs, { cwd: "/work/link/.." });
  const id = await service.dispatch({ op: "open", args: ["file", 0] }) as number;
  expect(await service.dispatch({ op: "read", args: [id, 20, 0] })).toEqual(bytes("canonical"));
  await service.close();
});

it("exclusive open bypasses following capability probes and atomically refuses final self-loop entries", async () => {
  const { createDeviceFuseFileSystem } = await import("../src/fs/devices/index.js");
  const fs = createMemoryFuseFileSystem();
  await symlinkFusePath(fs, "/self", "/self");
  const devices = createDeviceFuseFileSystem(fs);
  const service = new PythonFileSystem( devices, { cwd: "/" });
  await expect(service.dispatch({ op: "open", args: ["/self", 193] })).rejects.toMatchObject({ code: "EEXIST" });
  expect(await readlinkFusePath(fs, "/self")).toBe("/self");
  await service.close();
});

it("preserves readonly mutation precedence over descriptor capability refusal", async () => {
  const { createQuotaFuseFileSystem } = await import("../src/fs/quota/index.js");
  const { createDeviceFuseFileSystem } = await import("../src/fs/devices/index.js");
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/file", bytes("safe"));
  const readonly = createReadOnlyFuseFileSystem(createQuotaFuseFileSystem((fs), { maxBytes: 4 }));
  await expect(openFuseFile(readonly, "/file", { flag: "r", access: "write" })).rejects.toMatchObject({ code: "EROFS" });
  for (const view of [readonly, createDeviceFuseFileSystem(readonly)]) {
    const service = new PythonFileSystem( view, { cwd: "/" });
    await expect(service.dispatch({ op: "open", args: ["/file", 1] })).rejects.toMatchObject({ code: "EROFS" });
    await expect(service.dispatch({ op: "open", args: ["/new", 192] })).rejects.toMatchObject({ code: "EROFS" });
    await service.close();
  }
  expect(await readFuseFile(fs, "/file")).toEqual(bytes("safe"));
});

it('changes append mode on the retained descriptor without changing access or position', async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, '/file', bytes('abc'));
  const service = new PythonFileSystem(fs, { cwd: '/', maxTransferBytes: 3 });
  try {
    const fd = await service.dispatch({ op: 'open', args: ['/file', 2 | 1024] });
    await service.dispatch({ op: 'rename', args: ['/file', '/moved'] });
    await service.dispatch({ op: 'setAppend', args: [fd, false] });
    expect(await service.dispatch({ op: 'write', args: [fd, bytes('X'), null] })).toBe(1);
    await service.dispatch({ op: 'setAppend', args: [fd, true] });
    expect(await service.dispatch({ op: 'position', args: [fd] })).toBe(1);
    expect(await service.dispatch({ op: 'write', args: [fd, bytes('Y'), null] })).toBe(1);
    expect(await service.dispatch({ op: 'position', args: [fd] })).toBe(4);
    await service.dispatch({ op: 'setAppend', args: [fd, false] });
    expect(await service.dispatch({ op: 'write', args: [fd, bytes('Z'), 1] })).toBe(1);
    expect(await readFuseFile(fs, '/moved')).toEqual(bytes('XZcY'));
    await expect(service.dispatch({ op: 'write', args: [fd, bytes('long'), 0] })).rejects.toMatchObject({ code: 'EFBIG' });
    await expect(service.dispatch({ op: 'setAppend', args: [fd, 1] })).rejects.toMatchObject({ code: 'EINVAL' });
    const readOnly = await service.dispatch({ op: 'open', args: ['/moved', 0] });
    await service.dispatch({ op: 'setAppend', args: [readOnly, true] });
    await expect(service.dispatch({ op: 'write', args: [readOnly, bytes('!'), null] })).rejects.toMatchObject({ code: 'EBADF' });
    await service.dispatch({ op: 'close', args: [fd] });
    await expect(service.dispatch({ op: 'setAppend', args: [fd, true] })).rejects.toMatchObject({ code: 'EBADF' });
  } finally { await service.close(); await fs.destroy(); }
});
