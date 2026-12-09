import { expect, test } from "vitest";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { openFuseFile, readFuseFile, writeFuseFile } from "../src/fs/fuse-runtime.js";
import { renameFusePath, removeFusePath, linkFusePath } from "../src/fs/fuse-path-mutations.js";
import { createQuotaFuseFileSystem } from "../src/fs/quota/fuse.js";
import { createMountFuseFileSystem } from "../src/fs/mount/index.js";
import { createDeviceFuseFileSystem } from "../src/fs/devices/fuse.js";
import { createOverlayFuseFileSystem } from "../src/fs/overlay/fuse.js";
import { scopeFuseFileSystem } from "../src/fs/fuse-scoped.js";
import { compareFuseInodes } from "../src/fs/fuse-identity.js";
import { objectPublicationFixture as fixture } from "./helpers/object-publication.js";
import { createPrivateSqliteStorage } from "../../safe-bash-sqlite-engine/src/sqlite-private.js";
import { openFileOutput } from "../../safe-bash-contracts/src/filesystem-output.js";
import { PythonFileSystem } from "../src/python/filesystem.js";
const bytes = (text: string) => new TextEncoder().encode(text);
const text = (value: Uint8Array) => new TextDecoder().decode(value);

test("native object publication handles write admission without in-place backend mutations", async () => {
  const { fs } = await fixture(true, 4, store => { delete store.write; delete store.append; });
  await writeFuseFile(fs, "/new", bytes("one"));
  await writeFuseFile(fs, "/new", bytes("two"), { flag: "a" });
  expect(text(await readFuseFile(fs, "/new"))).toBe("onetwo");
});

test("native object output cannot finish successfully after unfinished cleanup discarded it", async () => {
  const { fs, namespace } = await fixture(true);
  const cleanups: Array<() => void | Promise<void>> = [];
  const output = await openFileOutput({ fs, signal: new AbortController().signal,
    registerCleanup(cleanup) { cleanups.push(cleanup); } }, "/file", { flag: "a" });
  await output.sink.write(bytes("suffix"));
  for (const cleanup of cleanups) await cleanup();
  await expect(output.finish()).rejects.toMatchObject({ code: "EBADF" });
  expect(text(await readFuseFile(namespace, "/file"))).toBe("original");
});

test.each(["guest", "teardown"] as const)("Python %s close discards a cancelled private suffix", async route => {
  const { fs, namespace } = await fixture(true);
  const controller = new AbortController();
  const python = new PythonFileSystem(fs, { cwd: "/", signal: controller.signal });
  const handle = await python.dispatch({ op: "open", args: ["/file", 1025] });
  await python.dispatch({ op: "write", args: [handle, bytes("suffix"), null] });
  controller.abort(new Error("cancelled Python"));
  if (route === "guest") await python.dispatch({ op: "close", args: [handle] });
  await python.close();
  expect(text(await readFuseFile(namespace, "/file"))).toBe("original");
});

test("Python successful teardown publishes an unclosed writable descriptor", async () => {
  const { fs, namespace } = await fixture(true);
  const python = new PythonFileSystem(fs, { cwd: "/" });
  const handle = await python.dispatch({ op: "open", args: ["/file", 1025] });
  await python.dispatch({ op: "write", args: [handle, bytes("suffix"), null] });
  await python.close();
  expect(text(await readFuseFile(namespace, "/file"))).toBe("originalsuffix");
});


test.each(["fsync", "data", "all", "truncate"] as const)("native object %s waits for backend durability after publication", async operation => {
  const calls: boolean[] = [];
  const { fs, events } = await fixture(true, 4, store => {
    const fsync = store.fsync!;
    store.fsync = async (...args) => { calls.push(args[2]); await fsync(...args); };
  });
  const writer = await openFuseFile(fs, "/file", { flag: "r", access: "readwrite",
    ...operation !== "fsync" ? { synchronization: operation === "data" ? "data" as const : "all" as const } : {},
  });
  if (operation === "truncate") await fs.setattr!(writer.ino, { size: 4n }, writer.fh);
  else await fs.write!(writer.ino, writer.fh, 0n, bytes("sync"));
  if (operation === "fsync") await fs.fsync!(writer.ino, writer.fh, true);
  expect(events.publications).toBe(1);
  expect(calls).toEqual([operation === "fsync" || operation === "data"]);
  await fs.fsync!(writer.ino, writer.fh, false);
  expect(calls).toHaveLength(2);
  expect(events.publications).toBe(1);
  await writer.release();
});

test("native object refuses unsupported durability before publishing private bytes", async () => {
  const { fs, events } = await fixture(true, 4, store => { delete store.fsync; });
  const writer = await openFuseFile(fs, "/file", { flag: "r", access: "readwrite" });
  await fs.write!(writer.ino, writer.fh, 0n, bytes("sync"));
  await expect(fs.fsync!(writer.ino, writer.fh, true)).rejects.toMatchObject({ code: "ENOTSUP" });
  expect(events.publications).toBe(0);
  await expect(openFuseFile(fs, "/new", { flag: "wx", synchronization: "all" })).rejects.toMatchObject({ code: "ENOTSUP" });
  await expect(fs.lookup(fs.root, bytes("new"))).rejects.toMatchObject({ code: "ENOENT" });
  await writer.release();
});

test("native object handles pin versions and publish private bytes conditionally", async () => {
  const { fs, namespace, events } = await fixture();
  const reader = await openFuseFile(fs, "/file", { flag: "r" });
  const writer = await openFuseFile(fs, "/file", { flag: "r", access: "readwrite" });
  expect(await fs.fileInfo!(writer.ino, writer.fh)).toMatchObject({ publication: "conditional", seekable: true });
  expect(await fs.write!(writer.ino, writer.fh, 0n, bytes("new!"))).toBe(4);
  expect(text(await readFuseFile(namespace, "/file"))).toBe("original");
  await fs.flush!(writer.ino, writer.fh);
  expect(text(await readFuseFile(namespace, "/file"))).toBe("new!inal");
  expect(text(await fs.read(reader.ino, reader.fh, 0n, 8))).toBe("original");
  expect(events.publications).toBe(1);
  expect(events.largestRead).toBeLessThanOrEqual(4);
  expect(events.largestChunk).toBeLessThanOrEqual(4);
  await writer.release(); await reader.release();
});

test("native object discard retires only unpublished changes", async () => {
  const { fs, namespace } = await fixture(true);
  const entry = await fs.lookup(fs.root, bytes("file")), fh = await fs.open(entry.ino, { access: "readwrite" });
  await fs.write!(entry.ino, fh, 0n, bytes("saved!!!")); await fs.flush!(entry.ino, fh);
  await fs.write!(entry.ino, fh, 0n, bytes("private!")); await fs.release(entry.ino, fh, { discard: true });
  await fs.forget(entry.ino, 1);
  expect(text(await readFuseFile(namespace, "/file"))).toBe("saved!!!");
});

test("native object failed whole-file append discards its private suffix", async () => {
  const { fs, namespace } = await fixture(true), reason = new Error("producer failed");
  await expect(writeFuseFile(fs, "/file", (async function* () { yield bytes("suffix"); throw reason; })(), { flag: "a" })).rejects.toBe(reason);
  expect(text(await readFuseFile(namespace, "/file"))).toBe("original");
});

test("native object aborted command output discards its private suffix", async () => {
  const { fs, namespace } = await fixture(true), reason = new Error("command failed");
  const output = await openFileOutput({ fs, signal: new AbortController().signal }, "/file", { flag: "a" });
  await output.sink.write(bytes("suffix")); await output.abort(reason);
  expect(text(await readFuseFile(namespace, "/file"))).toBe("original");
});

test.each(["direct", "scope", "mount", "devices", "overlay", "quota"])("native object %s destruction discards outstanding private writes", async wrapper => {
  const { fs, namespace, events } = await fixture(true), lower = createMemoryFuseFileSystem();
  const view = wrapper === "scope" ? scopeFuseFileSystem(fs, () => {}, new AbortController().signal)
    : wrapper === "mount" ? createMountFuseFileSystem([{ path: "/", core: fs, readOnly: false }])
    : wrapper === "devices" ? createDeviceFuseFileSystem(fs)
    : wrapper === "overlay" ? createOverlayFuseFileSystem({ upper: fs, lower })
    : wrapper === "quota" ? createQuotaFuseFileSystem(fs, { maxBytes: 16 }) : fs;
  const file = await openFuseFile(view, "/file", { flag: "a" }); await view.append!(file.ino, file.fh, bytes("suffix"));
  await view.destroy(); expect(events.publications).toBe(0);
  if (wrapper !== "direct") expect(text(await readFuseFile(namespace, "/file"))).toBe("original");
  await lower.destroy();
});

test("native object SQLite private storage forwards discarded release", async () => {
  const { fs, events } = await fixture(true);
  const storage = await createPrivateSqliteStorage({ fs, directory: "/", signal: new AbortController().signal, maxFiles: 2 });
  const file = await openFuseFile(storage.fs, storage.directory + "/db", { flag: "wx", access: "readwrite" });
  await storage.fs.write!(file.ino, file.fh, 0n, bytes("private"));
  await storage.fs.release(file.ino, file.fh, { discard: true });
  await storage.fs.forget(file.ino, 1);
  expect(events.publications).toBe(0);
  await storage.close();
});

test.each([false, true])("native object deferred mount release preserves discard=%s", async discard => {
  const { fs, namespace } = await fixture(true);
  const mounted = createMountFuseFileSystem([{ path: "/", core: fs, readOnly: false }]);
  const quota = createQuotaFuseFileSystem(mounted, { maxBytes: 32 });
  const file = await openFuseFile(quota, "/file", { flag: "a" }); await quota.append!(file.ino, file.fh, bytes("suffix"));
  await file.release({ discard }); await quota.destroy(); await mounted.destroy();
  expect(text(await readFuseFile(namespace, "/file"))).toBe(discard ? "original" : "originalsuffix");
});

test("native object quota over mount reports publication conflicts from release", async () => {
  const { fs } = await fixture(true);
  const mounted = createMountFuseFileSystem([{ path: "/", core: fs, readOnly: false }]);
  const quota = createQuotaFuseFileSystem(mounted, { maxBytes: 64 });
  const first = await openFuseFile(quota, "/file", { flag: "a" });
  const second = await openFuseFile(quota, "/file", { flag: "a" });
  await quota.append!(first.ino, first.fh, bytes("first"));
  await quota.append!(second.ino, second.fh, bytes("second"));
  await first.release();
  const outcome = await Promise.allSettled([second.release()]);
  const cleanup = await Promise.allSettled([quota.destroy(), mounted.destroy()]);
  expect(outcome).toMatchObject([{ status: "rejected", reason: { code: "EAGAIN" } }]);
  expect(cleanup).toMatchObject([{ status: "fulfilled" }, { status: "fulfilled" }]);
});

test("native object SQLite failed private truncation discards its image", async () => {
  const { fs } = await fixture(true), reason = new Error("private truncation failed"); let failing = false;
  const backing = { ...fs, async setattr(...args: Parameters<NonNullable<typeof fs.setattr>>) {
    const stat = await fs.setattr!(...args); if (failing) throw reason; return stat;
  } };
  const storage = await createPrivateSqliteStorage({ fs: backing, directory: "/", signal: new AbortController().signal, maxFiles: 2 });
  await writeFuseFile(storage.fs, storage.directory + "/db", bytes("saved"));
  const parent = await storage.fs.lookup(storage.fs.root, bytes(storage.directory.slice(1))); failing = true;
  await expect(storage.fs.create!(parent.ino, bytes("db"), { flag: "w", access: "write" })).rejects.toBe(reason);
  expect(text(await readFuseFile(storage.fs, storage.directory + "/db"))).toBe("saved");
  await storage.fs.forget(parent.ino, 1); await storage.close();
});

test("native object spill storage bounds working pages and publishes once on release", async () => {
  const { fs, namespace, events } = await fixture(true);
  const writer = await openFuseFile(fs, "/file", { flag: "r", access: "readwrite" });
  await fs.setattr!(writer.ino, { size: 0n }, writer.fh);
  for (let index = 0; index < 8; index++) await fs.write!(writer.ino, writer.fh, BigInt(index * 4), bytes("page"));
  expect(text(await readFuseFile(namespace, "/file"))).toBe("original");
  expect(events.publications).toBe(0);
  await writer.release();
  expect(text(await readFuseFile(namespace, "/file"))).toBe("page".repeat(8));
  expect(events.publications).toBe(1);
  expect(events.largestChunk).toBe(4);
});

test.each(["rename", "unlink", "replacement", "hardlink"])("native object publication retains its inode after %s", async change => {
  const { fs, namespace } = await fixture();
  const reader = await openFuseFile(fs, "/file", { flag: "r" });
  const writer = await openFuseFile(fs, "/file", { flag: "r", access: "readwrite" });
  if (change === "rename") await renameFusePath(fs, "/file", "/moved");
  if (change === "unlink") await removeFusePath(fs, "/file");
  if (change === "hardlink") await linkFusePath(fs, "/file", "/alias");
  if (change === "replacement") {
    await writeFuseFile(namespace, "/replacement", bytes("replacement"));
    await renameFusePath(namespace, "/replacement", "/file");
  }
  await fs.write!(writer.ino, writer.fh, 0n, bytes("mine"));
  await fs.flush!(writer.ino, writer.fh);
  expect(text(await fs.read(writer.ino, writer.fh, 0n, 8))).toBe("mineinal");
  expect(text(await fs.read(reader.ino, reader.fh, 0n, 8))).toBe("original");
  if (change === "unlink") await expect(readFuseFile(fs, "/file")).rejects.toMatchObject({ code: "ENOENT" });
  else if (change === "replacement") expect(text(await readFuseFile(fs, "/file"))).toBe("replacement");
  else expect(text(await readFuseFile(fs, change === "rename" ? "/moved" : "/alias"))).toBe("mineinal");
  await writer.release(); await reader.release();
});

test("native object pinned content does not pin an obsolete link count", async () => {
  const { fs } = await fixture();
  const reader = await openFuseFile(fs, "/file", { flag: "r" });
  await removeFusePath(fs, "/file");
  expect((await fs.getattr(reader.ino, reader.fh)).nlink).toBe(0n);
  expect(text(await fs.read(reader.ino, reader.fh, 0n, 8))).toBe("original");
  await reader.release();
});

test("native object stale publication poisons its writer without overwriting another generation", async () => {
  const { fs, namespace, events } = await fixture();
  const writer = await openFuseFile(fs, "/file", { flag: "r", access: "readwrite" });
  await fs.write!(writer.ino, writer.fh, 0n, bytes("mine"));
  await writeFuseFile(namespace, "/file", bytes("external"));
  let failure: unknown;
  try { await fs.flush!(writer.ino, writer.fh); } catch (error) { failure = error; }
  expect(failure).toMatchObject({ code: "EAGAIN" });
  await expect(writer.release()).rejects.toBe(failure);
  expect(text(await readFuseFile(namespace, "/file"))).toBe("external");
  expect(events.publications).toBe(0);
});

test("native object truncating opens publish the empty generation before returning", async () => {
  const { fs, namespace, events } = await fixture();
  const writer = await openFuseFile(fs, "/file", { flag: "w" });
  expect(await readFuseFile(namespace, "/file")).toEqual(new Uint8Array());
  expect(events.publications).toBe(1);
  await writer.release();
});

test.each(["scope", "mount", "devices"])("native object publication remains visible through %s", async wrapper => {
  const { fs, namespace } = await fixture();
  const view = wrapper === "scope" ? scopeFuseFileSystem(fs, () => {}, new AbortController().signal)
    : wrapper === "mount" ? createMountFuseFileSystem([{ path: "/", core: fs, readOnly: false }]) : createDeviceFuseFileSystem(fs);
  try {
    const reader = await openFuseFile(view, "/file", { flag: "r" });
    try { expect(await view.fileInfo!(reader.ino, reader.fh)).toMatchObject({ publication: "conditional" }); }
    finally { await reader.release(); }
    const writer = await openFuseFile(view, "/file", { flag: "w" });
    try { expect(await readFuseFile(namespace, "/file")).toEqual(new Uint8Array()); }
    finally { await writer.release(); }
  } finally { await view.destroy(); }
});

test.each([false, true])("native object private shrink and growth zero removed data with spill=%s", async spill => {
  const { fs, namespace } = await fixture(spill);
  const writer = await openFuseFile(fs, "/file", { flag: "r", access: "readwrite" });
  await fs.setattr!(writer.ino, { size: 1n }, writer.fh);
  await fs.setattr!(writer.ino, { size: 8n }, writer.fh);
  expect(await fs.read(writer.ino, writer.fh, 0n, 8)).toEqual(Uint8Array.of(111, 0, 0, 0, 0, 0, 0, 0));
  expect(text(await readFuseFile(namespace, "/file"))).toBe("original");
  await writer.release();
  expect(await readFuseFile(namespace, "/file")).toEqual(Uint8Array.of(111, 0, 0, 0, 0, 0, 0, 0));
});

test("native object read preserves the cancellation reason when its lease also fails", async () => {
  let started!: () => void, reject!: (reason: unknown) => void;
  const entered = new Promise<void>(resolve => { started = resolve; });
  const gate = new Promise<never>((_resolve, fail) => { reject = fail; });
  const { fs } = await fixture(false, 4, store => {
    const acquire = store.acquireVersion;
    store.acquireVersion = async (...args) => {
      const version = await acquire(...args);
      return { ...version, async read() { started(); return gate; } };
    };
  });
  const reader = await openFuseFile(fs, "/file", { flag: "r" });
  const controller = new AbortController(), reason = new Error("cancelled read");
  const assertion = expect(fs.read(reader.ino, reader.fh, 0n, 4, { signal: controller.signal })).rejects.toBe(reason);
  await entered; controller.abort(reason); reject(new Error("late storage failure"));
  await assertion; await reader.release();
});

test("native object retains store methods at construction", async () => {
  const { fs, store } = await fixture();
  store.acquireVersion = async () => { throw new Error("replaced acquisition"); };
  store.publishVersion = async () => { throw new Error("replaced publication"); };
  const writer = await openFuseFile(fs, "/file", { flag: "r", access: "readwrite" });
  await fs.write!(writer.ino, writer.fh, 0n, bytes("held"));
  await writer.release();
});

test.each(["acquireVersion", "publishVersion"] as const)("native object rejects a foreign inode receipt from %s", async operation => {
  const { fs } = await fixture(false, 4, store => {
    if (operation === "acquireVersion") {
      const acquire = store.acquireVersion;
      store.acquireVersion = async (...args) => {
        const lease = await acquire(...args);
        return { ...lease, stat: { ...lease.stat, ino: lease.stat.ino! + 1n } };
      };
    } else {
      const publish = store.publishVersion!;
      store.publishVersion = async (...args) => {
        const lease = await publish(...args);
        return { ...lease, stat: { ...lease.stat, ino: lease.stat.ino! + 1n } };
      };
    }
  });
  if (operation === "acquireVersion") {
    await expect(openFuseFile(fs, "/file", { flag: "r" })).rejects.toMatchObject({ code: "EIO" });
  } else {
    const writer = await openFuseFile(fs, "/file", { flag: "r", access: "readwrite" });
    await fs.write!(writer.ino, writer.fh, 0n, bytes("mine"));
    await expect(fs.flush!(writer.ino, writer.fh)).rejects.toMatchObject({ code: "EIO" });
    await expect(writer.release()).rejects.toMatchObject({ code: "EIO" });
  }
});

test("native object without publication rejects creation before changing the namespace", async () => {
  const { fs, namespace } = await fixture(false, 4, store => { delete store.publishVersion; });
  await expect(openFuseFile(fs, "/new", { flag: "wx" })).rejects.toMatchObject({ code: "ENOTSUP" });
  await expect(namespace.lookup(namespace.root, bytes("new"))).rejects.toMatchObject({ code: "ENOENT" });
  expect(text(await readFuseFile(fs, "/file"))).toBe("original");
});

test("native object failed acquisition removes its owned creation", async () => {
  const failure = new Error("lease failed");
  const { fs, namespace } = await fixture(false, 4, store => {
    store.acquireVersion = async () => { throw failure; };
  });
  await expect(openFuseFile(fs, "/new", { flag: "wx", ownCleanup: true })).rejects.toBe(failure);
  await expect(namespace.lookup(namespace.root, bytes("new"))).rejects.toMatchObject({ code: "ENOENT" });
});

test("native object retained reads expose current permission metadata", async () => {
  const { fs } = await fixture();
  const reader = await openFuseFile(fs, "/file", { flag: "r" });
  await fs.setattr!(reader.ino, { mode: 0o600 });
  expect((await fs.getattr(reader.ino, reader.fh)).mode! & 0o777).toBe(0o600);
  expect(text(await fs.read(reader.ino, reader.fh, 0n, 8))).toBe("original");
  await reader.release();
});

test("native object malformed publication remains poisoned when cancellation accompanies the receipt", async () => {
  const controller = new AbortController(), reason = new Error("cancelled malformed receipt");
  const { fs, events } = await fixture(false, 4, store => {
    const publish = store.publishVersion!;
    store.publishVersion = async (...args) => {
      const lease = await publish(...args); controller.abort(reason);
      return { ...lease, stat: { ...lease.stat, size: 1n } };
    };
  });
  const writer = await openFuseFile(fs, "/file", { flag: "r", access: "readwrite" });
  await fs.write!(writer.ino, writer.fh, 0n, bytes("mine"));
  await expect(fs.flush!(writer.ino, writer.fh, { signal: controller.signal })).rejects.toBe(reason);
  await expect(fs.read(writer.ino, writer.fh, 0n, 8)).rejects.toMatchObject({ code: "EIO" });
  await expect(writer.release()).rejects.toMatchObject({ code: "EIO" });
  expect(events.publications).toBe(1);
});

test("native object truncation returns its committed private size after cancellation", async () => {
  const controller = new AbortController();
  const { fs } = await fixture(true, 4, store => {
    const create = store.createStaging!;
    store.createStaging = async (...args) => {
      const staging = await create(...args);
      return { ...staging, async truncate(...input) {
        await staging.truncate(...input); controller.abort(new Error("after truncate"));
      } };
    };
  });
  const writer = await openFuseFile(fs, "/file", { flag: "r", access: "readwrite" });
  await fs.write!(writer.ino, writer.fh, 0n, bytes("mine"));
  expect((await fs.setattr!(writer.ino, { size: 1n }, writer.fh, { signal: controller.signal })).size).toBe(1n);
  expect(text(await fs.read(writer.ino, writer.fh, 0n, 8))).toBe("m");
  await writer.release();
});

test.each(["direct", "scope", "mount", "devices", "overlay", "quota"])("native object failed truncating open discards unpublished bytes through %s", async wrapper => {
  const controller = new AbortController(), reason = new Error("cancelled truncation");
  const { fs, namespace, events } = await fixture(true);
  const aborting = { ...fs, setattr: async (...args: Parameters<NonNullable<typeof fs.setattr>>) => {
    const result = await fs.setattr!(...args); controller.abort(reason); return result;
  } };
  const lower = createMemoryFuseFileSystem();
  const view = wrapper === "scope" ? scopeFuseFileSystem(aborting, () => {}, new AbortController().signal)
    : wrapper === "mount" ? createMountFuseFileSystem([{ path: "/", core: aborting, readOnly: false }])
    : wrapper === "devices" ? createDeviceFuseFileSystem(aborting)
    : wrapper === "overlay" ? createOverlayFuseFileSystem({ upper: aborting, lower })
    : wrapper === "quota" ? createQuotaFuseFileSystem(aborting, { maxBytes: 8 }) : aborting;
  await expect(openFuseFile(view, "/file", { flag: "w", signal: controller.signal })).rejects.toBe(reason);
  expect(text(await readFuseFile(namespace, "/file"))).toBe("original");
  expect(events.publications).toBe(0);
  if (wrapper !== "direct") await view.destroy();
  await lower.destroy();
});

test("native object identity is preserved through independent scoped views", async () => {
  const { fs } = await fixture();
  const left = scopeFuseFileSystem(fs, () => {}, new AbortController().signal);
  const right = scopeFuseFileSystem(fs, () => {}, new AbortController().signal);
  try {
    const a = await left.lookup(left.root, bytes("file")), b = await right.lookup(right.root, bytes("file"));
    expect(await compareFuseInodes(left, a.ino, right, b.ino, {})).toBe(true);
    await left.forget(a.ino, 1); await right.forget(b.ino, 1);
  } finally { await left.destroy(); await right.destroy(); }
});

test("native object retains acquired staging methods and their receiver", async () => {
  let mutate!: () => void;
  const { fs } = await fixture(true, 4, store => {
    const create = store.createStaging!;
    store.createStaging = async (...args) => {
      const staging = await create(...args);
      const readPage = staging.readPage;
      staging.readPage = function (...input) { expect(this).toBe(staging); return readPage(...input); };
      mutate = () => { staging.readPage = async () => { throw new Error("redirected stage"); }; };
      return staging;
    };
  });
  const writer = await openFuseFile(fs, "/file", { flag: "r", access: "readwrite" });
  await fs.write!(writer.ino, writer.fh, 0n, bytes("mine")); mutate();
  expect(text(await fs.read(writer.ino, writer.fh, 0n, 8))).toBe("mineinal");
  await writer.release();
});

test.each(["read", "acquire"])("native object destruction cancels and drains a cooperative %s", async operation => {
  let entered!: () => void, finish!: () => void, signal: AbortSignal | undefined;
  const started = new Promise<void>(resolve => { entered = resolve; });
  const gate = new Promise<void>(resolve => { finish = resolve; });
  const { fs } = await fixture(false, 4, store => {
    const acquire = store.acquireVersion;
    store.acquireVersion = async (...args) => {
      const lease = await acquire(...args);
      if (operation === "acquire") {
        signal = args[2].signal; entered(); await gate; return lease;
      }
      return { ...lease, async read(offset, count, options) {
        signal = options?.signal; entered(); await gate;
        options?.signal?.throwIfAborted(); return lease.read(offset, count, options);
      } };
    };
  });
  const pending = operation === "acquire" ? openFuseFile(fs, "/file", { flag: "r" }) : (async () => {
    const reader = await openFuseFile(fs, "/file", { flag: "r" });
    return fs.read(reader.ino, reader.fh, 0n, 4);
  })();
  const result = pending.catch(error => error);
  await started;
  const destruction = fs.destroy();
  try { expect(signal?.aborted).toBe(true); }
  finally { finish(); await destruction; }
  expect(await result).toMatchObject({ code: "EBADF" });
});

test("native object adopts an acknowledged publication before reporting cancellation", async () => {
  const controller = new AbortController(), reason = new Error("cancelled after commit");
  const { fs, namespace, events } = await fixture(false, 4, store => {
    const publish = store.publishVersion!;
    store.publishVersion = async (...args) => {
      const result = await publish(...args); controller.abort(reason); return result;
    };
  });
  const writer = await openFuseFile(fs, "/file", { flag: "r", access: "readwrite" });
  await fs.write!(writer.ino, writer.fh, 0n, bytes("done"));
  await expect(fs.flush!(writer.ino, writer.fh, { signal: controller.signal })).rejects.toBe(reason);
  expect(text(await readFuseFile(namespace, "/file"))).toBe("doneinal");
  expect(text(await fs.read(writer.ino, writer.fh, 0n, 8))).toBe("doneinal");
  await fs.flush!(writer.ino, writer.fh);
  expect(events.publications).toBe(1);
  await writer.release();
});

test("native object spill write reports acknowledged progress after cancellation and remains usable", async () => {
  const controller = new AbortController(), reason = new Error("cancelled after page");
  const { fs, namespace } = await fixture(true, 4, store => {
    const create = store.createStaging!;
    store.createStaging = async (...args) => {
      const staging = await create(...args);
      return { ...staging, async writePage(...input) {
        await staging.writePage(...input); controller.abort(reason);
      } };
    };
  });
  const writer = await openFuseFile(fs, "/file", { flag: "r", access: "readwrite" });
  expect(await fs.write!(writer.ino, writer.fh, 0n, bytes("doneMORE"), { signal: controller.signal })).toBe(4);
  expect(text(await fs.read(writer.ino, writer.fh, 0n, 8))).toBe("doneinal");
  await writer.release();
  expect(text(await readFuseFile(namespace, "/file"))).toBe("doneinal");
});

test("native object private stats do not reuse the published content revision", async () => {
  const { fs, namespace } = await fixture();
  const writer = await openFuseFile(fs, "/file", { flag: "r", access: "readwrite" });
  const published = await fs.getattr(writer.ino, writer.fh);
  expect(published.revision).toBeDefined();
  await fs.write!(writer.ino, writer.fh, 0n, bytes("mine"));
  expect((await fs.getattr(writer.ino, writer.fh)).revision).toBeUndefined();
  expect((await namespace.getattr(writer.ino)).revision).toBe(published.revision);
  await fs.flush!(writer.ino, writer.fh);
  expect((await fs.getattr(writer.ino, writer.fh)).revision).toBeDefined();
  expect((await fs.getattr(writer.ino, writer.fh)).revision).not.toBe(published.revision);
  await writer.release();
});

test("native object refuses a published revision guard after private content changes", async () => {
  const { fs } = await fixture();
  const writer = await openFuseFile(fs, "/file", { flag: "r", access: "readwrite" });
  await fs.write!(writer.ino, writer.fh, 0n, bytes("mine"));
  await expect(fs.setattr!(writer.ino, { size: 1n }, writer.fh, { expected: writer.attr.revision! })).rejects.toMatchObject({ code: "EAGAIN" });
  expect(text(await fs.read(writer.ino, writer.fh, 0n, 8))).toBe("mineinal");
  await writer.release();
});

test.each(["read", "write", "setattr"])("native object %s requires bigint offsets and sizes", async operation => {
  const { fs } = await fixture();
  const writer = await openFuseFile(fs, "/file", { flag: "r", access: "readwrite" });
  const invalid = 0 as unknown as bigint;
  await expect((async () => {
    if (operation === "read") return fs.read(writer.ino, writer.fh, invalid, 1);
    if (operation === "write") return fs.write!(writer.ino, writer.fh, invalid, bytes("x"));
    return fs.setattr!(writer.ino, { size: invalid }, writer.fh);
  })()).rejects.toMatchObject({ code: "EINVAL" });
  expect(text(await fs.read(writer.ino, writer.fh, 0n, 8))).toBe("original");
  await writer.release();
});

test("native object staging admission preserves earlier writes and destruction retires its backend", async () => {
  const { fs, namespace } = await fixture();
  const writer = await openFuseFile(fs, "/file", { flag: "r", access: "readwrite" });
  await fs.write!(writer.ino, writer.fh, 0n, bytes("good"));
  await expect(fs.write!(writer.ino, writer.fh, 4n, bytes("nope"))).rejects.toMatchObject({ code: "ENOSPC" });
  await writer.release();
  expect(text(await readFuseFile(namespace, "/file"))).toBe("goodinal");
  await fs.destroy();
  await expect(namespace.getattr(namespace.root)).rejects.toMatchObject({ code: "EBADF" });
  expect(Reflect.get(fs, "acquireVersion")).toBeUndefined();
  expect(Reflect.get(fs, "publishVersion")).toBeUndefined();
});

test.each([false, true])("native object quota reserves pinned versions during namespace publication, lateReader=%s", async lateReader => {
  const { fs } = await fixture(true);
  const quota = createQuotaFuseFileSystem(fs, { maxBytes: 12 });
  let reader = lateReader ? undefined : await openFuseFile(quota, "/file", { flag: "r" });
  const entry = await quota.lookup(quota.root, bytes("file"));
  try {
    await expect(quota.publish!(quota.root, bytes("file"), (async function* () {
      yield bytes("replacement!");
      if (lateReader) reader = await openFuseFile(quota, "/file", { flag: "r" });
    })(), { expected: entry.attr.revision!, preserveIdentity: true })).rejects.toMatchObject({ code: "ENOSPC" });
    expect(text(await readFuseFile(fs, "/file"))).toBe("original");
    if (reader) expect(text(await quota.read(reader.ino, reader.fh, 0n, 8))).toBe("original");
  } finally { await reader?.release(); await quota.forget(entry.ino, 1); await quota.destroy(); }
});

test("native object namespace publication charges shared retained content once across aliases", async () => {
  const { fs } = await fixture(true);
  const root = createMemoryFuseFileSystem();
  const mounted = createMountFuseFileSystem([{ path: "/", core: root, readOnly: false }, { path: "/a", core: fs, readOnly: false }, { path: "/b", core: fs, readOnly: false }]);
  const quota = createQuotaFuseFileSystem(mounted, { maxBytes: 32 });
  const first = await openFuseFile(quota, "/a/file", { flag: "r" });
  const second = await openFuseFile(quota, "/b/file", { flag: "r" });
  const parent = await quota.lookup(quota.root, bytes("a"));
  try {
    const entry = await quota.publish!(parent.ino, bytes("file"), (async function* () { yield bytes("replacement!"); })(), {
      expected: (await quota.getattr(first.ino)).revision!, preserveIdentity: true,
    });
    await quota.forget(entry.ino, 1);
    expect(text(await quota.read(first.ino, first.fh, 0n, 8))).toBe("original");
    expect(text(await quota.read(second.ino, second.fh, 0n, 8))).toBe("original");
    await expect(quota.symlink!(parent.ino, bytes("extra"), bytes("x"))).rejects.toMatchObject({ code: "ENOSPC" });
  } finally {
    await first.release(); await second.release(); await quota.forget(parent.ino, 1);
    await quota.destroy(); await mounted.destroy(); await root.destroy();
  }
});

test.each(["data", "all"] as const)("native object quota refreshes synchronized %s publication accounting", async synchronization => {
  const { fs } = await fixture(true);
  const quota = createQuotaFuseFileSystem(fs, { maxBytes: 20 });
  const writer = await openFuseFile(quota, "/file", { flag: "r", access: "readwrite", synchronization });
  const reader = await openFuseFile(quota, "/file", { flag: "r" });
  try {
    await quota.write!(writer.ino, writer.fh, 8n, bytes("grow"));
    await expect(quota.symlink!(quota.root, bytes("extra"), bytes("x"))).rejects.toMatchObject({ code: "ENOSPC" });
    await reader.release();
    const extra = await quota.symlink!(quota.root, bytes("extra"), bytes("released"));
    await quota.forget(extra.ino, 1);
  } finally { await reader.release(); await writer.release(); await quota.destroy(); }
});

test("native object quota reserves private growth separately for concurrent writers", async () => {
  const { fs } = await fixture(false, 8);
  const quota = createQuotaFuseFileSystem(fs, { maxBytes: 20 });
  const first = await openFuseFile(quota, "/file", { flag: "r", access: "readwrite" });
  const second = await openFuseFile(quota, "/file", { flag: "r", access: "readwrite" });
  try {
    await quota.write!(first.ino, first.fh, 8n, bytes("grow"));
    await expect(quota.write!(second.ino, second.fh, 8n, bytes("more"))).rejects.toMatchObject({ code: "ENOSPC" });
  } finally {
    await Promise.allSettled([first.release(), second.release()]);
    await quota.destroy();
  }
});

test("native object quota keeps a releasing writer charged during a namespace scan", async () => {
  let releaseDuringScan: (() => void) | undefined;
  let finish!: () => void, publishing!: () => void;
  const gate = new Promise<void>(resolve => { finish = resolve; });
  const started = new Promise<void>(resolve => { publishing = resolve; });
  const { fs } = await fixture(true, 4, store => {
    const getattr = store.getattr, publish = store.publishVersion!;
    store.getattr = async (...args) => {
      const attr = await getattr(...args);
      if (args[1] === undefined && releaseDuringScan) {
        const release = releaseDuringScan; releaseDuringScan = undefined; release();
      }
      return attr;
    };
    store.publishVersion = async (...args) => { publishing(); await gate; return publish(...args); };
  });
  const quota = createQuotaFuseFileSystem(fs, { maxBytes: 12 });
  const writer = await openFuseFile(quota, "/file", { flag: "r", access: "readwrite" });
  await quota.write!(writer.ino, writer.fh, 8n, bytes("grow"));
  let closing: Promise<void> | undefined;
  releaseDuringScan = () => { closing = quota.release(writer.ino, writer.fh); };
  const creating = quota.symlink!(quota.root, bytes("extra"), bytes("more"));
  await started;
  finish();
  try { await expect(creating).rejects.toMatchObject({ code: "ENOSPC" }); }
  finally { finish(); await closing; await quota.forget(writer.ino, 1); await quota.destroy(); }
});

test("native object quota truncation retains old bytes without reserving them twice", async () => {
  const { fs } = await fixture(true);
  const quota = createQuotaFuseFileSystem(fs, { maxBytes: 8 });
  const reader = await openFuseFile(quota, "/file", { flag: "r" });
  const writer = await openFuseFile(quota, "/file", { flag: "w" });
  try {
    expect((await quota.getattr(writer.ino)).size).toBe(0n);
    expect(text(await quota.read(reader.ino, reader.fh, 0n, 8))).toBe("original");
    await expect(quota.write!(writer.ino, writer.fh, 0n, bytes("x"))).rejects.toMatchObject({ code: "ENOSPC" });
    await reader.release();
    expect(await quota.write!(writer.ino, writer.fh, 0n, bytes("released"))).toBe(8);
  } finally { await reader.release(); await writer.release(); await quota.destroy(); }
});

test("native object quota restarts a scan whose writer finishes releasing during observation", async () => {
  let releaseDuringScan: (() => Promise<void>) | undefined;
  const { fs } = await fixture(true, 4, store => {
    const getattr = store.getattr;
    store.getattr = async (...args) => {
      const attr = await getattr(...args);
      if (args[1] === undefined && releaseDuringScan) {
        const release = releaseDuringScan; releaseDuringScan = undefined; await release();
      }
      return attr;
    };
  });
  const quota = createQuotaFuseFileSystem(fs, { maxBytes: 12 });
  const writer = await openFuseFile(quota, "/file", { flag: "r", access: "readwrite" });
  await quota.write!(writer.ino, writer.fh, 8n, bytes("grow"));
  releaseDuringScan = () => quota.release(writer.ino, writer.fh);
  try { await expect(quota.symlink!(quota.root, bytes("extra"), bytes("more"))).rejects.toMatchObject({ code: "ENOSPC" }); }
  finally { await quota.forget(writer.ino, 1); await quota.destroy(); }
});

test("native object quota reserves the old generation pinned by another reader before writing", async () => {
  const { fs } = await fixture(false, 8);
  const quota = createQuotaFuseFileSystem(fs, { maxBytes: 16 });
  const writer = await openFuseFile(quota, "/file", { flag: "r", access: "readwrite" });
  const reader = await openFuseFile(quota, "/file", { flag: "r" });
  try {
    await expect(quota.write!(writer.ino, writer.fh, 8n, bytes("grow"))).rejects.toMatchObject({ code: "ENOSPC" });
    await reader.release();
    expect(await quota.write!(writer.ino, writer.fh, 8n, bytes("grow"))).toBe(4);
  } finally { await Promise.allSettled([reader.release(), writer.release()]); await quota.destroy(); }
});

test("native object quota reserves retention when a reader opens after private growth", async () => {
  const { fs } = await fixture(false, 8);
  const quota = createQuotaFuseFileSystem(fs, { maxBytes: 12 });
  const writer = await openFuseFile(quota, "/file", { flag: "r", access: "readwrite" });
  try {
    expect(await quota.write!(writer.ino, writer.fh, 8n, bytes("grow"))).toBe(4);
    await expect(openFuseFile(quota, "/file", { flag: "r" })).rejects.toMatchObject({ code: "ENOSPC" });
    await quota.flush!(writer.ino, writer.fh);
    const current = await openFuseFile(quota, "/file", { flag: "r" });
    expect(text(await quota.read(current.ino, current.fh, 0n, 12))).toBe("originalgrow");
    await current.release();
  } finally { await writer.release(); await quota.destroy(); }
});

test("native object quota keeps an old published generation charged until its reader closes", async () => {
  const { fs } = await fixture(false, 8);
  const quota = createQuotaFuseFileSystem(fs, { maxBytes: 20 });
  const writer = await openFuseFile(quota, "/file", { flag: "r", access: "readwrite" });
  const reader = await openFuseFile(quota, "/file", { flag: "r" });
  try {
    await quota.write!(writer.ino, writer.fh, 8n, bytes("grow"));
    await quota.flush!(writer.ino, writer.fh);
    await expect(writeFuseFile(quota, "/other", bytes("x"))).rejects.toMatchObject({ code: "ENOSPC" });
    await reader.release();
    await writeFuseFile(quota, "/other", bytes("released"));
    expect(text(await readFuseFile(quota, "/other"))).toBe("released");
  } finally { await Promise.allSettled([reader.release(), writer.release()]); await quota.destroy(); }
});

test("native object quota reserves retention before a pending private write settles", async () => {
  const { fs } = await fixture(false, 8);
  const write = fs.write!;
  let entered!: () => void, finish!: () => void;
  const started = new Promise<void>(resolve => { entered = resolve; });
  const gate = new Promise<void>(resolve => { finish = resolve; });
  fs.write = async (...args) => { entered(); await gate; return write(...args); };
  const quota = createQuotaFuseFileSystem(fs, { maxBytes: 12 });
  const writer = await openFuseFile(quota, "/file", { flag: "r", access: "readwrite" });
  const pending = quota.write!(writer.ino, writer.fh, 8n, bytes("grow"));
  await started;
  try { await expect(openFuseFile(quota, "/file", { flag: "r" })).rejects.toMatchObject({ code: "ENOSPC" }); }
  finally { finish(); await pending; await writer.release(); await quota.destroy(); }
});

test("native object quota charges a reader acquired across a completed publication", async () => {
  let entered!: () => void, finish!: () => void;
  const started = new Promise<void>(resolve => { entered = resolve; });
  const gate = new Promise<void>(resolve => { finish = resolve; });
  const { fs } = await fixture(false, 8, store => {
    const acquire = store.acquireVersion;
    let calls = 0;
    store.acquireVersion = async (...args) => {
      const result = await acquire(...args);
      if (++calls === 2) { entered(); await gate; }
      return result;
    };
  });
  const quota = createQuotaFuseFileSystem(fs, { maxBytes: 12 });
  const writer = await openFuseFile(quota, "/file", { flag: "r", access: "readwrite" });
  await quota.write!(writer.ino, writer.fh, 8n, bytes("grow"));
  const pending = openFuseFile(quota, "/file", { flag: "r" });
  const rejected = expect(pending).rejects.toMatchObject({ code: "ENOSPC" });
  await started;
  try { await quota.flush!(writer.ino, writer.fh); }
  finally { finish(); }
  try { await rejected; }
  finally { await writer.release(); await quota.destroy(); }
});

test("native object quota reserves pinned content before a handle-less resize", async () => {
  const { fs } = await fixture(false, 8);
  const quota = createQuotaFuseFileSystem(fs, { maxBytes: 12 });
  const reader = await openFuseFile(quota, "/file", { flag: "r" });
  const entry = await quota.lookup(quota.root, bytes("file"));
  try {
    await expect(quota.setattr!(entry.ino, { size: 12n })).rejects.toMatchObject({ code: "ENOSPC" });
    expect((await quota.getattr(entry.ino)).size).toBe(8n);
    await reader.release();
    expect((await quota.setattr!(entry.ino, { size: 12n })).size).toBe(12n);
  } finally { await reader.release(); await quota.forget(entry.ino, 1); await quota.destroy(); }
});

test("native object quota counts alias growth and one shared retained generation", async () => {
  const { fs } = await fixture(false, 8);
  const root = createMemoryFuseFileSystem();
  const mounted = createMountFuseFileSystem([{ path: "/", core: root, readOnly: false }, { path: "/a", core: fs, readOnly: false }, { path: "/b", core: fs, readOnly: false }]);
  const quota = createQuotaFuseFileSystem(mounted, { maxBytes: 32 });
  const writer = await openFuseFile(quota, "/a/file", { flag: "r", access: "readwrite" });
  const reader = await openFuseFile(quota, "/b/file", { flag: "r", access: "readwrite" });
  try {
    expect(await quota.write!(writer.ino, writer.fh, 8n, bytes("grow"))).toBe(4);
    await expect(quota.write!(reader.ino, reader.fh, 8n, bytes("more"))).rejects.toMatchObject({ code: "ENOSPC" });
    await quota.flush!(writer.ino, writer.fh);
    expect(text(await quota.read(reader.ino, reader.fh, 0n, 8))).toBe("original");
    await expect(writeFuseFile(quota, "/a/extra", bytes("x"))).rejects.toMatchObject({ code: "ENOSPC" });
    await reader.release();
    await writeFuseFile(quota, "/a/extra", bytes("free"));
  } finally { await Promise.allSettled([writer.release(), reader.release()]); await quota.destroy(); await mounted.destroy(); await root.destroy(); }
});

test("native object quota keeps unlinked current and pinned older generations charged", async () => {
  const { fs } = await fixture(false, 8);
  const quota = createQuotaFuseFileSystem(fs, { maxBytes: 20 });
  const writer = await openFuseFile(quota, "/file", { flag: "r", access: "readwrite" });
  const reader = await openFuseFile(quota, "/file", { flag: "r" });
  try {
    await quota.write!(writer.ino, writer.fh, 8n, bytes("grow"));
    await removeFusePath(quota, "/file");
    await quota.flush!(writer.ino, writer.fh);
    await expect(writeFuseFile(quota, "/extra", bytes("x"))).rejects.toMatchObject({ code: "ENOSPC" });
    expect(text(await quota.read(reader.ino, reader.fh, 0n, 8))).toBe("original");
    await reader.release();
    await writeFuseFile(quota, "/extra", bytes("released"));
  } finally { await Promise.allSettled([writer.release(), reader.release()]); await quota.destroy(); }
});
