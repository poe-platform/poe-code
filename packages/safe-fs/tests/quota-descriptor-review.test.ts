import { describe, expect, it, vi } from "vitest";
import type { FuseFileSystem, FuseStat } from "../src/contracts/fuse.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { FileSystemQuotaError, createQuotaFuseFileSystem } from "../src/fs/quota/index.js";
import { openFuseFile, readFuseFile, writeFuseFile } from "../src/fs/fuse-runtime.js";

const bytes = (text: string) => new TextEncoder().encode(text);
function deferred<Value>() {
  let resolve!: (value: Value) => void;
  const promise = new Promise<Value>(complete => { resolve = complete; });
  return { promise, resolve };
}
async function fixture(maxBytes = 6) {
  const source = createMemoryFuseFileSystem();
  await writeFuseFile(source, "/file", bytes("abc"));
  const quota = createQuotaFuseFileSystem(source, { maxBytes });
  return { source, quota };
}

describe("quota native handle acquisition", () => {
  it("preserves a throwing open getter and releases admission", async () => {
    const { source, quota } = await fixture(4), original = source.open, failure = new Error("open getter failed");
    Object.defineProperty(source, "open", { configurable: true, get() { throw failure; } });
    try { await expect(openFuseFile(quota, "/file", { flag: "r", access: "readwrite" })).rejects.toBe(failure); }
    finally { Object.defineProperty(source, "open", { configurable: true, writable: true, value: original }); }
    const file = await openFuseFile(quota, "/file", { flag: "r", access: "readwrite" });
    try { await quota.write!(file.ino, file.fh, 3n, bytes("d")); expect(await readFuseFile(source, "/file")).toEqual(bytes("abcd")); }
    finally { await file.release(); await quota.destroy(); }
  });

  it("does not acquire when reading the open method cancels admission", async () => {
    const { source, quota } = await fixture(), controller = new AbortController(), original = source.open, acquire = vi.fn(original);
    Object.defineProperty(source, "open", { configurable: true, get() { controller.abort(false); return acquire; } });
    try {
      await expect(openFuseFile(quota, "/file", { flag: "r", signal: controller.signal })).rejects.toBe(false);
      expect(acquire).not.toHaveBeenCalled();
    } finally { Object.defineProperty(source, "open", { configurable: true, writable: true, value: original }); await quota.destroy(); }
  });

  it("drains cleanup after handle metadata throws without replacing its failure", async () => {
    const { source, quota } = await fixture(), failure = new Error("profile failed"), cleanupFailure = new Error("release failed");
    const entered = deferred<void>(), resume = deferred<void>(), release = source.release;
    vi.spyOn(source, "fileInfo").mockRejectedValueOnce(failure);
    const closing = vi.spyOn(source, "release").mockImplementationOnce(async (...args) => {
      entered.resolve(); await resume.promise; await release(...args); throw cleanupFailure;
    });
    let settled = false;
    const outcome = openFuseFile(quota, "/file", { flag: "r" }).then(value => { settled = true; return { value }; }, error => { settled = true; return { error }; });
    try { await entered.promise; expect(settled).toBe(false); }
    finally { resume.resolve(); await outcome; }
    expect(await outcome).toEqual({ error: failure }); expect(closing).toHaveBeenCalledTimes(1);
    const recovered = await openFuseFile(quota, "/file", { flag: "r" }); await recovered.release(); await quota.destroy();
  });

  it("waits for dispatched metadata and cleanup before reporting late cancellation", async () => {
    const { source, quota } = await fixture(), entered = deferred<void>(), resume = deferred<void>();
    const cleanupEntered = deferred<void>(), cleanupResume = deferred<void>(), controller = new AbortController();
    const info = source.fileInfo!, release = source.release;
    vi.spyOn(source, "fileInfo").mockImplementationOnce(async (...args) => { const result = await info(...args); entered.resolve(); await resume.promise; return result; });
    const closing = vi.spyOn(source, "release").mockImplementationOnce(async (...args) => { cleanupEntered.resolve(); await cleanupResume.promise; await release(...args); throw new Error("late release failed"); });
    let settled = false;
    const outcome = openFuseFile(quota, "/file", { flag: "r", signal: controller.signal }).then(value => { settled = true; return { value }; }, error => { settled = true; return { error }; });
    try {
      await entered.promise; controller.abort(null); await new Promise<void>(resolve => setImmediate(resolve));
      expect(settled).toBe(false); expect(closing).not.toHaveBeenCalled();
      resume.resolve(); await cleanupEntered.promise; expect(settled).toBe(false);
    } finally { resume.resolve(); cleanupResume.resolve(); await outcome; }
    expect(await outcome).toEqual({ error: null }); expect(closing).toHaveBeenCalledTimes(1); await quota.destroy();
  });
});

describe("quota native cancellation and failure", () => {
  it.each(["readdir", "lookup"] as const)("canceled %s census prevents writes and drains admitted metadata", async method => {
    const { source, quota } = await fixture(), file = await openFuseFile(quota, "/file", { flag: "r", access: "readwrite" });
    const entered = deferred<void>(), resume = deferred<void>(), controller = new AbortController();
    if (method === "readdir") {
      const original = source.readdir;
      vi.spyOn(source, "readdir").mockImplementationOnce(async (...args) => { const result = await original(...args); entered.resolve(); await resume.promise; return result; });
    } else {
      const original = source.lookup;
      vi.spyOn(source, "lookup").mockImplementationOnce(async (...args) => { const result = await original(...args); entered.resolve(); await resume.promise; return result; });
    }
    const write = vi.spyOn(source, "write"), close = vi.spyOn(source, "release");
    let settled = false;
    const outcome = quota.write!(file.ino, file.fh, 3n, bytes("d"), { signal: controller.signal }).then(value => { settled = true; return { value }; }, error => { settled = true; return { error }; });
    await entered.promise; controller.abort(false);
    const closing = file.release();
    try { await new Promise<void>(resolve => setImmediate(resolve)); expect(settled).toBe(false); }
    finally { resume.resolve(); await Promise.all([outcome, closing]); }
    expect(await outcome).toEqual({ error: false }); expect(write).not.toHaveBeenCalled(); expect(close).toHaveBeenCalledTimes(1);
    expect(await readFuseFile(source, "/file")).toEqual(bytes("abc")); await writeFuseFile(quota, "/other", bytes("def")); await quota.destroy();
  });

  it("release drains dispatched writes and preserves their receipt after late cancellation", async () => {
    const { source, quota } = await fixture(4), file = await openFuseFile(quota, "/file", { flag: "r", access: "readwrite" });
    const entered = deferred<void>(), resume = deferred<void>(), events: string[] = [], write = source.write!, release = source.release;
    vi.spyOn(source, "write").mockImplementationOnce(async (ino, fh, offset, data) => { events.push("write-start"); entered.resolve(); await resume.promise; const count = await write(ino, fh, offset, data); events.push("write-end"); return count; });
    const closingSpy = vi.spyOn(source, "release").mockImplementation(async (...args) => { events.push("release"); await release(...args); });
    const controller = new AbortController(); let settled = false;
    const outcome = quota.write!(file.ino, file.fh, 0n, bytes("d"), { signal: controller.signal }).then(value => { settled = true; return { value }; }, error => { settled = true; return { error }; });
    await entered.promise; controller.abort(0); const closing = file.release();
    try {
      expect(file.release()).toBe(closing); await new Promise<void>(resolve => setImmediate(resolve));
      expect(settled).toBe(false); expect(closingSpy).not.toHaveBeenCalled();
    } finally { resume.resolve(); await Promise.all([outcome, closing]); }
    // Native writes report committed bytes. A higher-level operation observes
    // cancellation after accounting for that receipt.
    expect(await outcome).toEqual({ value: 1 }); expect(events).toEqual(["write-start", "write-end", "release"]);
    expect(closingSpy).toHaveBeenCalledTimes(1); expect(await readFuseFile(source, "/file")).toEqual(bytes("dbc"));
    await writeFuseFile(quota, "/other", bytes("e")); await quota.destroy();
  });

  it.each(["write", "setattr"] as const)("failed backend %s growth preserves bytes and releases its reservation", async method => {
    const { source, quota } = await fixture(4), file = await openFuseFile(quota, "/file", { flag: "r", access: "readwrite" });
    const before = await quota.getattr(file.ino, file.fh), failure = new Error("growth refused");
    if (method === "write") vi.spyOn(source, "write").mockRejectedValueOnce(failure);
    else vi.spyOn(source, "setattr").mockRejectedValueOnce(failure);
    try {
      await expect(method === "write" ? quota.write!(file.ino, file.fh, 3n, bytes("d")) : quota.setattr!(file.ino, { size: 4n }, file.fh)).rejects.toBe(failure);
      expect(await quota.getattr(file.ino, file.fh)).toEqual(before); expect(await readFuseFile(source, "/file")).toEqual(bytes("abc"));
      await writeFuseFile(quota, "/other", bytes("e"));
      await expect(quota.setattr!(file.ino, { size: 4n }, file.fh)).rejects.toBeInstanceOf(FileSystemQuotaError);
    } finally { await file.release(); await quota.destroy(); }
  });
});

describe("quota native metadata and writes", () => {
  it("retained authority survives missing and mutable display identities", async () => {
    const source = createMemoryFuseFileSystem(); await writeFuseFile(source, "/file", bytes("abc")); await writeFuseFile(source, "/other", bytes("x"));
    const identities = new Map<object, object>(), metadata = (stat: FuseStat) => {
      const result = { ...stat }; delete result.identityDomain; delete result.dev; delete result.ino; delete result.nlink; return result;
    };
    const view: FuseFileSystem = { ...source,
      async getattr(...args) { return metadata(await source.getattr(...args)); },
      async lookup(...args) { const result = await source.lookup(...args); return { ...result, attr: metadata(result.attr) }; },
    };
    const quota = createQuotaFuseFileSystem(view, { maxBytes: 5 }), file = await openFuseFile(quota, "/file", { flag: "r", access: "readwrite" });
    try {
      await quota.write!(file.ino, file.fh, 3n, bytes("d"));
      view.getattr = async (...args) => { const attr = await source.getattr(...args); identities.set(args[0], {}); return { ...attr, identityDomain: identities.get(args[0])!, dev: 0n, ino: 1n }; };
      await expect(quota.write!(file.ino, file.fh, 4n, bytes("e"))).rejects.toBeInstanceOf(FileSystemQuotaError);
      expect(await readFuseFile(source, "/file")).toEqual(bytes("abcd")); expect(await readFuseFile(source, "/other")).toEqual(bytes("x"));
    } finally { await file.release(); await quota.destroy(); }
  });

  it.each([-1n, -1, 3.5, NaN, undefined, null])("rejects malformed native sizes %s before mutation", async size => {
    const { source, quota } = await fixture(), file = await openFuseFile(quota, "/file", { flag: "r", access: "readwrite" });
    const stat = await source.getattr(file.ino, file.fh), write = vi.spyOn(source, "write");
    const metadata = vi.spyOn(source, "getattr").mockResolvedValue({ ...stat, size } as FuseStat);
    try { await expect(quota.write!(file.ino, file.fh, 3n, bytes("d"))).rejects.toMatchObject({ code: "EIO" }); expect(write).not.toHaveBeenCalled(); }
    finally { metadata.mockRestore(); await file.release(); await quota.destroy(); }
  });

  it("charges the supplied byte view, returns short writes, and measures actual growth", async () => {
    const { source, quota } = await fixture(5), file = await openFuseFile(quota, "/file", { flag: "r", access: "readwrite" });
    const write = source.write!, writing = vi.spyOn(source, "write").mockImplementationOnce((ino, fh, offset, data, options) => write(ino, fh, offset, data.subarray(0, 1), options));
    try {
      const view = bytes("!de?").subarray(1, 3);
      expect(await quota.write!(file.ino, file.fh, 3n, view)).toBe(1); expect(writing).toHaveBeenCalledTimes(1);
      expect(writing.mock.calls[0]?.[3]).toEqual(view); expect(await readFuseFile(source, "/file")).toEqual(bytes("abcd"));
      await writeFuseFile(quota, "/other", bytes("x")); await expect(quota.write!(file.ino, file.fh, 4n, bytes("e"))).rejects.toBeInstanceOf(FileSystemQuotaError);
    } finally { await file.release(); await quota.destroy(); }
  });

  it("keeps positioned writes separate from atomic appends", async () => {
    const { source, quota } = await fixture(4), file = await openFuseFile(quota, "/file", { flag: "r", access: "readwrite" });
    try {
      await quota.write!(file.ino, file.fh, 0n, bytes("X")); expect(await quota.append!(file.ino, file.fh, bytes("d"))).toEqual({ count: 1, position: 4n });
      await quota.write!(file.ino, file.fh, 1n, bytes("Y")); await expect(quota.append!(file.ino, file.fh, bytes("e"))).rejects.toBeInstanceOf(FileSystemQuotaError);
      expect(await readFuseFile(source, "/file")).toEqual(bytes("XYcd"));
    } finally { await file.release(); await quota.destroy(); }
  });

  it.each(["success", "failure"] as const)("empty write %s at a distant offset does not reserve growth", async outcome => {
    const { source, quota } = await fixture(3), file = await openFuseFile(quota, "/file", { flag: "r", access: "readwrite" });
    const failure = new Error("empty write failed"), write = vi.spyOn(source, "write");
    if (outcome === "success") write.mockResolvedValueOnce(0); else write.mockRejectedValueOnce(failure);
    try {
      const operation = quota.write!(file.ino, file.fh, BigInt(Number.MAX_SAFE_INTEGER), new Uint8Array());
      if (outcome === "success") expect(await operation).toBe(0); else await expect(operation).rejects.toBe(failure);
      expect(write).toHaveBeenCalledTimes(1); expect(await readFuseFile(source, "/file")).toEqual(bytes("abc"));
    } finally { await file.release(); await quota.destroy(); }
  });

  it("empty writes validate access and offsets", async () => {
    const { quota } = await fixture(3), file = await openFuseFile(quota, "/file", { flag: "r" });
    try {
      await expect(quota.write!(file.ino, file.fh, -1n, new Uint8Array())).rejects.toMatchObject({ code: "EINVAL" });
      await expect(quota.write!(file.ino, file.fh, 0n, new Uint8Array())).rejects.toMatchObject({ code: "EBADF" });
    } finally { await file.release(); await quota.destroy(); }
  });
});
