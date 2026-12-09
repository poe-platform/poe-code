import { expect, it, onTestFinished, vi } from "vitest";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { openRealFuseFileSystem } from "../src/fs/real/index.js";
import { openFuseFile, readFuseFileStream, statFusePath, writeFuseFile } from "../src/fs/fuse-runtime.js";
import { mkdirFusePath, linkFusePath, removeFusePath, renameFusePath, setattrFusePath, symlinkFusePath } from "../src/fs/fuse-path-mutations.js";
import { nativeRealBinding, nativeRealStat } from "./helpers/native-real-binding.js";
import { loadNativeSeekBinding } from "../src/node/native-seek.js";
vi.mock("../src/node/native-seek.js", () => ({ loadNativeSeekBinding: vi.fn() }));
const encode = (value: string) => new TextEncoder().encode(value), decode = (value: Uint8Array) => new TextDecoder().decode(value);
async function fixture(adapter: "memory" | "native", cleanupFailure?: Error) {
  const binding = nativeRealBinding(), stat = nativeRealStat({ ino: 2n, mode: 0o100644, size: 3n });
  binding.realLookup.mockResolvedValue({ errno: 0, fd: 11, stat });
  binding.realGetattr.mockImplementation(async fd => ({ errno: 0, stat: fd === 10 ? nativeRealStat() : stat }));
  binding.realOpen.mockResolvedValue({ errno: 0, fd: 30 });
  binding.realRead.mockImplementation(async (_fd, offset, maximum) => ({ errno: 0, bytes: encode("abc").slice(Number(offset), Number(offset) + maximum) }));
  binding.seekEnd.mockResolvedValue({ errno: 0, offset: 3n });
  vi.mocked(loadNativeSeekBinding).mockResolvedValue(binding);
  const fs = adapter === "memory" ? createMemoryFuseFileSystem() : await openRealFuseFileSystem("/machine");
  if (adapter === "memory") await writeFuseFile(fs, "/file", encode("abc"));
  onTestFinished(async () => {
    if (cleanupFailure) await expect(fs.destroy()).rejects.toBe(cleanupFailure);
    else await fs.destroy();
    vi.restoreAllMocks();
  });
  return { fs, binding };
}

for (const adapter of ["memory", "native"] as const) {
  it(`${adapter} retained reads expose owned positional bytes, exact metadata and EOF`, async () => {
    const { fs } = await fixture(adapter), file = await openFuseFile(fs, "/file", { flag: "r" });
    try {
      const before = await fs.getattr(file.ino, file.fh);
      expect(before).toMatchObject({ size: 3n, type: "file" });
      expect(await fs.seekEnd!(file.ino, file.fh)).toBe(3n);
      const first = await fs.read(file.ino, file.fh, 1n, 2);
      expect(decode(first)).toBe("bc"); first.fill(0);
      expect(decode(await fs.read(file.ino, file.fh, 0n, 8))).toBe("abc");
      expect(await fs.read(file.ino, file.fh, 3n, 2)).toHaveLength(0);
      expect(await fs.read(file.ino, file.fh, 0n, 0)).toHaveLength(0);
      const after = await fs.getattr(file.ino, file.fh);
      expect(after).not.toBe(before);
      expect(after).toMatchObject({ size: before.size, ino: before.ino, identityDomain: before.identityDomain });
    } finally { await file.release(); }
  });

  it(`${adapter} pinned operations never repeat namespace lookup`, async () => {
    const { fs } = await fixture(adapter), file = await openFuseFile(fs, "/file", { flag: "r" });
    fs.lookup = vi.fn(async () => { throw new Error("namespace lookup forbidden"); });
    try {
      expect((await fs.getattr(file.ino, file.fh)).size).toBe(3n);
      expect(decode(await fs.read(file.ino, file.fh, 0n, 3))).toBe("abc");
      expect(fs.lookup).not.toHaveBeenCalled();
    } finally { await file.release(); }
  });

  it(`${adapter} owned release is idempotent and revokes further handle operations`, async () => {
    const { fs, binding } = await fixture(adapter), file = await openFuseFile(fs, "/file", { flag: "r" });
    const closing = file.release(); expect(file.release()).toBe(closing); await closing;
    await expect(fs.read(file.ino, file.fh, 0n, 1)).rejects.toMatchObject({ code: "EBADF" });
    await expect(fs.getattr(file.ino, file.fh)).rejects.toMatchObject({ code: "EBADF" });
    if (adapter === "native") expect(binding.realClose.mock.calls.filter(([fd]) => fd === 30)).toHaveLength(1);
  });

  for (const [offset, maximum] of [[-1n, 1], [0x8000000000000000n, 1], [0n, -1], [0n, 0.5], [0n, NaN], [0n, Infinity], [0n, Number.MAX_SAFE_INTEGER + 1]] as const) {
    it(`${adapter} rejects invalid native range ${String(offset)},${maximum} before reading`, async () => {
      const { fs, binding } = await fixture(adapter), file = await openFuseFile(fs, "/file", { flag: "r" });
      try { await expect(fs.read(file.ino, file.fh, offset, maximum)).rejects.toMatchObject({ code: "EINVAL" }); expect(binding.realRead).not.toHaveBeenCalled(); }
      finally { await file.release(); }
    });
  }

  for (const reason of [undefined, null, false, 0, "", NaN]) it(`${adapter} preserves per-operation cancellation ${String(reason)}`, async () => {
    const { fs, binding } = await fixture(adapter), signal = AbortSignal.abort(reason);
    await expect(openFuseFile(fs, "/file", { flag: "r", signal })).rejects.toBe(signal.reason);
    expect(binding.realOpen).not.toHaveBeenCalled();
    const file = await openFuseFile(fs, "/file", { flag: "r" });
    try {
      await expect(fs.read(file.ino, file.fh, 0n, 1, { signal })).rejects.toBe(signal.reason);
      await expect(fs.getattr(file.ino, file.fh, { signal })).rejects.toBe(signal.reason);
    } finally { await file.release(); }
  });

  it(`${adapter} acquisition cancellation does not revoke later operations`, async () => {
    const { fs } = await fixture(adapter), controller = new AbortController();
    const file = await openFuseFile(fs, "/file", { flag: "r", signal: controller.signal }); controller.abort(false);
    try { expect(decode(await fs.read(file.ino, file.fh, 0n, 3))).toBe("abc"); }
    finally { await file.release(); }
  });

  it(`${adapter} finite streaming retains range and chunk bounds`, async () => {
    const { fs } = await fixture(adapter), chunks = [];
    for await (const chunk of readFuseFileStream(fs, "/file", { start: 1, endExclusive: 3, chunkSize: 1 })) chunks.push(decode(chunk));
    expect(chunks).toEqual(["b", "c"]);
  });
}

it("memory retained storage survives rename, replacement, unlink, append and truncation", async () => {
  const { fs } = await fixture("memory");
  await linkFusePath(fs, "/file", "/alias");
  const file = await openFuseFile(fs, "/file", { flag: "r" }), before = file.attr;
  try {
    await renameFusePath(fs, "/file", "/old"); await writeFuseFile(fs, "/file", encode("new")); await removeFusePath(fs, "/old");
    await writeFuseFile(fs, "/alias", encode("d"), { flag: "a" });
    expect(decode(await fs.read(file.ino, file.fh, 0n, 8))).toBe("abcd");
    expect((await fs.getattr(file.ino, file.fh)).ino).toBe(before.ino);
    expect((await statFusePath(fs, "/file")).ino).not.toBe(before.ino);
    await setattrFusePath(fs, "/alias", { size: 0n });
    expect((await fs.getattr(file.ino, file.fh)).size).toBe(0n);
    await writeFuseFile(fs, "/alias", encode("reset"), { flag: "a" }); await removeFusePath(fs, "/alias");
    expect(decode(await fs.read(file.ino, file.fh, 0n, 8))).toBe("reset");
    expect((await fs.getattr(file.ino, file.fh)).nlink).toBe(0n);
  } finally { await file.release(); }
});

it("retained acquisition enforces file and traversal authority and resolves symlinks before dotdot", async () => {
  const { fs } = await fixture("memory");
  await setattrFusePath(fs, "/file", { mode: 0 });
  await expect(openFuseFile(fs, "/file", { flag: "r" })).rejects.toMatchObject({ code: "EACCES" });
  await mkdirFusePath(fs, "/dir/deeper", { recursive: true }); await writeFuseFile(fs, "/dir/sibling", encode("inside"));
  await writeFuseFile(fs, "/sibling", encode("wrong")); await symlinkFusePath(fs, "dir/deeper", "/hop");
  const file = await openFuseFile(fs, "/hop/../sibling", { flag: "r" });
  try { expect(decode(await fs.read(file.ino, file.fh, 0n, 8))).toBe("inside"); }
  finally { await file.release(); }
  await setattrFusePath(fs, "/dir", { mode: 0 });
  await expect(openFuseFile(fs, "/dir/sibling", { flag: "r" })).rejects.toMatchObject({ code: "EACCES" });
});

it("native release drains admitted reads and metadata before closing once", async () => {
  const { fs, binding } = await fixture("native"), file = await openFuseFile(fs, "/file", { flag: "r" });
  const enteredRead = Promise.withResolvers<void>(), enteredStat = Promise.withResolvers<void>(), readGate = Promise.withResolvers<void>(), statGate = Promise.withResolvers<void>();
  const read = binding.realRead.getMockImplementation()!, stat = binding.realGetattr.getMockImplementation()!;
  binding.realRead.mockImplementation(async (...args) => { enteredRead.resolve(); await readGate.promise; return read(...args); });
  binding.realGetattr.mockImplementation(async (...args) => { enteredStat.resolve(); await statGate.promise; return stat(...args); });
  const reading = fs.read(file.ino, file.fh, 0n, 3), stating = fs.getattr(file.ino, file.fh);
  await Promise.all([enteredRead.promise, enteredStat.promise]);
  const closing = file.release();
  try {
    expect(binding.realClose).not.toHaveBeenCalled();
    readGate.resolve(); expect(decode(await reading)).toBe("abc"); expect(binding.realClose).not.toHaveBeenCalled();
    statGate.resolve(); expect((await stating).size).toBe(3n); await closing;
    expect(binding.realClose.mock.calls.filter(([fd]) => fd === 30)).toHaveLength(1);
  } finally { readGate.resolve(); statGate.resolve(); await Promise.allSettled([reading, stating, closing]); }
});

for (const reason of [undefined, null, false, 0, "", NaN]) {
  it(`native late acquisition cancellation ${String(reason)} drains the new descriptor despite close failure`, async () => {
    const cleanupFailure = new Error("secondary close failure");
    const { fs, binding } = await fixture("native", cleanupFailure), controller = new AbortController();
    const entered = Promise.withResolvers<void>(), gate = Promise.withResolvers<void>();
    binding.realOpen.mockImplementation(async () => { entered.resolve(); await gate.promise; return { errno: 0, fd: 30 }; });
    binding.realClose.mockImplementation(async fd => { if (fd === 30) throw cleanupFailure; return { errno: 0 }; });
    const outcome = openFuseFile(fs, "/file", { flag: "r", signal: controller.signal }).then(() => ({ ok: true }), error => ({ error }));
    try { await entered.promise; controller.abort(reason); expect(binding.realClose).not.toHaveBeenCalled(); }
    finally { gate.resolve(); await outcome; }
    expect(await outcome).toEqual({ error: controller.signal.reason });
    expect(binding.realClose.mock.calls.filter(([fd]) => fd === 30)).toHaveLength(1);
  });

  it(`native operation and release preserve falsey binding failures ${String(reason)}`, async () => {
    const { fs, binding } = await fixture("native"), file = await openFuseFile(fs, "/file", { flag: "r" });
    binding.realRead.mockRejectedValue(reason); binding.realGetattr.mockRejectedValue(reason);
    await expect(fs.read(file.ino, file.fh, 0n, 1)).rejects.toBe(reason);
    await expect(fs.getattr(file.ino, file.fh)).rejects.toBe(reason);
    binding.realClose.mockImplementation(async fd => { if (fd === 30) throw reason; return { errno: 0 }; });
    const closing = file.release(); expect(file.release()).toBe(closing); await expect(closing).rejects.toBe(reason);
    await expect(file.release()).rejects.toBe(reason);
    expect(binding.realClose.mock.calls.filter(([fd]) => fd === 30)).toHaveLength(1);
  });
}

it("native errno failures expose no host path or native cause", async () => {
  const { fs, binding } = await fixture("native"), file = await openFuseFile(fs, "/file", { flag: "r" });
  binding.realRead.mockResolvedValue({ errno: 5 });
  try {
    const failure = await fs.read(file.ino, file.fh, 0n, 1).catch(error => error);
    expect(failure).toMatchObject({ code: "EIO" }); expect(failure.message).not.toContain("/machine"); expect(failure.cause).toBeUndefined();
  } finally { await file.release(); }
});
