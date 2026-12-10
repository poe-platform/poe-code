import { linkFusePath, readFuseDirectory, writeFuseFile, mkdirFusePath, renameFusePath, removeFusePath, symlinkFusePath } from "../src/runtime-core.js";
import assert from "node:assert/strict";
import { test } from "vitest";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { resolveFusePath, readFuseFile, iterateFuseDirectory } from "../src/fs/fuse-runtime.js";
import type { FuseDirectoryHandle, FuseFileHandle, FuseFileSystem, FuseInode } from "../src/contracts/fuse.js";
import { createMountFuseFileSystem } from "../src/fs/mount/fuse.js";
const bytes = (value: string) => new TextEncoder().encode(value);
const text = (value: Uint8Array) => new TextDecoder().decode(value);
const code = (expected: string) => (error: unknown) => (error as { code?: string })?.code === expected;
const source = (path: string, core: FuseFileSystem, readOnly = false) => ({ path, core, readOnly });

for (const operation of ["getattr", "create"] as const) test(`mount delegation rechecks cancellation after resolving ${operation}`, async () => {
  const memory = createMemoryFuseFileSystem(), backing = memory;
  const controller = new AbortController(), reason = new Error("backend getter cancelled");
  let armed = false, dispatched = false;
  const view = new Proxy(backing, { get(target, key) {
    const value = Reflect.get(target, key, target);
    if (key === operation && armed) {
      controller.abort(reason);
      return (...args: unknown[]) => { dispatched = true; return Reflect.apply(value, target, args); };
    }
    return value;
  } });
  const fs = createMountFuseFileSystem([source("/", view)]);
  armed = true;
  try {
    await assert.rejects(operation === "getattr" ? fs.getattr(fs.root, undefined, { signal: controller.signal })
      : fs.create!(fs.root, bytes("new"), { flag: "wx", signal: controller.signal }), error => error === reason);
    assert.equal(dispatched, false);
    assert.deepEqual(await readFuseDirectory(memory, "/").then(entries => entries.map(entry => text(entry.name))), []);
  } finally { await fs.destroy(); await backing.destroy(); }
});

function deferred() { let resolve!: () => void; const promise = new Promise<void>(done => { resolve = done; }); return { promise, resolve }; }
function instrument(core: FuseFileSystem, replacements: Partial<FuseFileSystem> = {}) {
  const calls = new Map<string, number>();
  const view = new Proxy(core, { get(target, name) {
    const value = Reflect.get(replacements, name) ?? Reflect.get(target, name);
    if (typeof value !== "function") return value;
    return (...args: unknown[]) => { calls.set(String(name), (calls.get(String(name)) ?? 0) + 1); return value(...args); };
  } });
  return { core: view, calls };
}
async function fixture() {
  const root = createMemoryFuseFileSystem(), mounted = createMemoryFuseFileSystem(), nested = createMemoryFuseFileSystem();
  await writeFuseFile(root, "/root-file", bytes("root")); await writeFuseFile(root, "/mnt", bytes("shadowed"));
  await writeFuseFile(mounted, "/file", bytes("mounted")); await mkdirFusePath(mounted, "/dir");
  await writeFuseFile(mounted, "/dir/old", bytes("retained")); await writeFuseFile(mounted, "/nested", bytes("shadowed"));
  await writeFuseFile(nested, "/nested-file", bytes("deep"));
  const core = createMountFuseFileSystem([source("/", root), source("/mnt", mounted),
    source("/mnt/nested", nested), source("/missing/deep", nested)]);
  return { root, mounted, nested, core };
}
async function listing(core: FuseFileSystem, path: string) {
  const result: string[] = [];
  for await (const entry of iterateFuseDirectory(core, path)) result.push(text(entry.name));
  return result;
}

test("ordinary mount lookups delegate live search checks without a separate access call", async () => {
  const backing = createMemoryFuseFileSystem();
  await writeFuseFile(backing, "/file", bytes("value"));
  const observed = instrument(backing), core = createMountFuseFileSystem([source("/", observed.core)]);
  try {
    const entry = await core.lookup(core.root, bytes("file"));
    await assert.rejects(core.lookup(entry.ino, bytes("child")), code("ENOTDIR"));
    await core.forget(entry.ino, 1);
    await backing.setattr!(backing.root, { mode: 0o600 });
    for (const name of ["file", "missing"]) await assert.rejects(core.lookup(core.root, bytes(name)), code("EACCES"));
    assert.equal(observed.calls.get("lookup"), 3);
    assert.equal(observed.calls.get("access") ?? 0, 0);
  } finally { await core.destroy(); await backing.destroy(); }
});

test("mount crossings keep parent search checks and virtual fallback preserves denials", async () => {
  const root = createMemoryFuseFileSystem(), mounted = createMemoryFuseFileSystem();
  const parent = instrument(root), target = instrument(mounted);
  const core = createMountFuseFileSystem([source("/", parent.core), source("/mnt", target.core), source("/missing/deep", target.core)]);
  try {
    const entry = await core.lookup(core.root, bytes("mnt"));
    await core.forget(entry.ino, 1);
    assert.equal(parent.calls.get("access"), 1);
    assert.equal(parent.calls.get("lookup") ?? 0, 0);
    assert.equal(target.calls.get("getattr"), 1);
    await root.setattr!(root.root, { mode: 0o600 });
    for (const name of ["mnt", "missing"]) await assert.rejects(core.lookup(core.root, bytes(name)), code("EACCES"));
    assert.equal(target.calls.get("getattr"), 1);
    await assert.rejects(core.access(core.root, 1), code("EACCES"));
    for (const path of ["/.", "/..", "/"]) await assert.rejects(resolveFusePath(core, path), code("EACCES"));
  } finally { await core.destroy(); await root.destroy(); await mounted.destroy(); }
});

test("mount roots, nested mounts and missing ancestors route without backing-path reads", async () => {
  const { core, root, mounted, nested } = await fixture();
  try {
    assert.equal(text(await readFuseFile(core, "/mnt/file")), "mounted");
    assert.equal(text(await readFuseFile(core, "/mnt/nested/nested-file")), "deep");
    assert.equal(text(await readFuseFile(core, "/missing/deep/nested-file")), "deep");
    assert.deepEqual(await listing(core, "/"), ["mnt", "missing", "root-file"]);
    assert.deepEqual(await listing(core, "/mnt"), ["nested", "file", "dir"]);
    assert.deepEqual(await listing(core, "/missing"), ["deep"]);
    const synthetic = await resolveFusePath(core, "/missing");
    await assert.rejects(core.lookup(synthetic.ino, bytes("root-file")), code("ENOENT"));
    await assert.rejects(core.access(synthetic.ino, 2), code("EROFS"));
    await synthetic.forget();
  } finally { await core.destroy(); await Promise.all([root.destroy(), mounted.destroy(), nested.destroy()]); }
});

test("backing aliases share one view identity while separate mounts reject cross-view handles", async () => {
  const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/file", bytes("value")); await linkFusePath(fs, "/file", "/alias");
  const core = createMountFuseFileSystem([source("/", createMemoryFuseFileSystem()), source("/a", fs), source("/b", fs)]);
  try {
    const a = await resolveFusePath(core, "/a/file"), alias = await resolveFusePath(core, "/a/alias"), b = await resolveFusePath(core, "/b/file");
    assert.equal(a.ino, alias.ino); assert.notEqual(a.ino, b.ino);
    const fh = await core.open(a.ino);
    await assert.rejects(core.read(b.ino, fh, 0n, 1), code("EBADF"));
    await assert.rejects(core.release(b.ino, fh), code("EBADF"));
    assert.equal(text(await core.read(a.ino, fh, 0n, 20)), "value");
    await core.release(a.ino, fh);
    await Promise.all([a.forget(), alias.forget(), b.forget()]);
  } finally { await core.destroy(); }
});

test("retained directory routing survives ancestor rename and replacement", async () => {
  const { core, mounted } = await fixture();
  try {
    const entry = await resolveFusePath(core, "/mnt/dir"), dh = await core.opendir(entry.ino);
    await renameFusePath(mounted, "/dir", "/moved"); await mkdirFusePath(mounted, "/dir"); await writeFuseFile(mounted, "/dir/new", bytes("wrong"));
    await entry.forget();
    assert.deepEqual((await core.readdir(entry.ino, dh, 0n, 2)).entries.map(item => text(item.name)), ["old"]);
    const child = await core.lookup(entry.ino, bytes("old")), fh = await core.open(child.ino);
    assert.equal(text(await core.read(child.ino, fh, 0n, 20)), "retained");
    await core.release(child.ino, fh); await core.forget(child.ino, 1); await core.releasedir(entry.ino, dh);
    await assert.rejects(core.getattr(entry.ino), code("EBADF"));
  } finally { await core.destroy(); }
});

test("open file authority survives unlink and final lookup retirement", async () => {
  const { core, mounted } = await fixture();
  try {
    const entry = await resolveFusePath(core, "/mnt/file"), fh = await core.open(entry.ino);
    await entry.forget(); await removeFusePath(mounted, "/file");
    assert.equal((await core.getattr(entry.ino, fh)).nlink, 0n);
    assert.equal(text(await core.read(entry.ino, fh, 0n, 20)), "mounted");
    await core.release(entry.ino, fh);
    await assert.rejects(core.getattr(entry.ino), code("EBADF"));
  } finally { await core.destroy(); }
});

test("readonly mount denies write admission independently of backing core", async () => {
  const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/file", bytes("value"));
  const core = createMountFuseFileSystem([source("/", fs, true)]);
  try {
    const entry = await resolveFusePath(core, "/file");
    await assert.rejects(core.access(entry.ino, 2), code("EROFS"));
    await assert.rejects(core.open(entry.ino, { access: "write" }), code("EROFS"));
    assert.equal(text(await readFuseFile(core, "/file")), "value");
  } finally { await core.destroy(); }
});

test("merged directory pages are lazy, bounded, revisitable and own their names", async () => {
  const root = createMemoryFuseFileSystem(); for (const name of ["mounted", "a", "b", "c"]) await writeFuseFile(root, `/${name}`, bytes(name));
  const seen: number[] = [], base = root;
  const tracked = instrument(base, { readdir: async (...args) => { seen.push(args[3]); return base.readdir(...args); } });
  const core = createMountFuseFileSystem([source("/", tracked.core), source("/mounted", createMemoryFuseFileSystem())]);
  try {
    const dh = await core.opendir(core.root);
    assert.equal(tracked.calls.get("readdir"), undefined);
    const first = await core.readdir(core.root, dh, 0n, 1);
    assert.equal(text(first.entries[0]!.name), "mounted"); assert.equal(tracked.calls.get("readdir"), 1);
    first.entries[0]!.name.fill(120);
    const second = await core.readdir(core.root, dh, first.entries[0]!.nextOffset, 1);
    assert.equal(text(second.entries[0]!.name), "a"); assert.ok(seen.every(value => value === 0 || value === 1));
    assert.deepEqual(await core.readdir(core.root, dh, first.entries[0]!.nextOffset, 1), second);
    assert.equal(text((await core.readdir(core.root, dh, 0n, 1)).entries[0]!.name), "mounted");
    assert.deepEqual((await core.readdir(core.root, dh, second.entries[0]!.nextOffset, 2)).entries.map(entry => text(entry.name)), ["b", "c"]);
    await core.releasedir(core.root, dh);
    assert.equal(tracked.calls.get("releasedir"), 1);
  } finally { await core.destroy(); }
});

test("backing u64 cookies remain opaque through the handle mapping", async () => {
  const fs = createMemoryFuseFileSystem(), base = fs, high = 0xfedcba9876543210n;
  const offsets: bigint[] = [];
  const fake = instrument(base, { readdir: async (_ino, _dh, offset) => {
    offsets.push(offset);
    return offset === 0n ? { entries: [{ name: bytes("item"), type: "file", nextOffset: high }], eof: false }
      : { entries: [], eof: true };
  } });
  const core = createMountFuseFileSystem([source("/", fake.core)]);
  try {
    const dh = await core.opendir(core.root), page = await core.readdir(core.root, dh, 0n, 1);
    assert.notEqual(page.entries[0]!.nextOffset, high);
    await core.readdir(core.root, dh, page.entries[0]!.nextOffset, 1);
    await core.readdir(core.root, dh, page.entries[0]!.nextOffset, 1);
    assert.deepEqual(offsets, [0n, high, high]);
  } finally { await core.destroy(); }
});

test("mutation rejects stale backing directory cookies until reopened", async () => {
  const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/a", bytes("a"));
  const core = createMountFuseFileSystem([source("/", fs)]);
  try {
    const dh = await core.opendir(core.root), page = await core.readdir(core.root, dh, 0n, 1);
    await writeFuseFile(fs, "/b", bytes("b"));
    await assert.rejects(core.readdir(core.root, dh, page.entries[0]!.nextOffset, 1), code("EAGAIN"));
    await core.releasedir(core.root, dh);
    assert.deepEqual(await listing(core, "/"), ["a", "b"]);
  } finally { await core.destroy(); }
});

test("malformed and foreign tokens, names, counts and cookies reject", async () => {
  const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/file", bytes("value"));
  const core = createMountFuseFileSystem([source("/", fs)]);
  try {
    const unknown = {} as FuseInode;
    await assert.rejects(core.getattr(unknown), code("EBADF"));
    for (const name of ["", ".", "..", "a/b", "a\0b"]) await assert.rejects(core.lookup(core.root, bytes(name)), code("EINVAL"));
    const entry = await core.lookup(core.root, bytes("file")), fh = await core.open(entry.ino), dh = await core.opendir(core.root);
    await assert.rejects(core.lookup(entry.ino, bytes("x")), code("ENOTDIR"));
    await assert.rejects(core.forget(entry.ino, 2), code("EINVAL"));
    await assert.rejects(core.readdir(core.root, fh as unknown as FuseDirectoryHandle, 0n, 1), code("EBADF"));
    await assert.rejects(core.read(entry.ino, dh as unknown as FuseFileHandle, 0n, 1), code("EBADF"));
    for (const offset of [-1n, 1n, 0x10000000000000000n]) await assert.rejects(core.readdir(core.root, dh, offset, 1), code("EINVAL"));
    for (const maximum of [-1, 1.5, Infinity]) await assert.rejects(core.readdir(core.root, dh, 0n, maximum), code("EINVAL"));
    await core.releasedir(core.root, dh); await assert.rejects(core.readdir(core.root, dh, 0n, 1), code("EBADF"));
  } finally { await core.destroy(); }
});

test("early iterator close retires its directory handle and borrows backing core", async () => {
  const fs = createMemoryFuseFileSystem(); for (let index = 0; index < 300; index++) await writeFuseFile(fs, `/f${index}`, bytes("x"));
  const tracked = instrument(fs), core = createMountFuseFileSystem([source("/", tracked.core)]);
  const entries = iterateFuseDirectory(core, "/");
  assert.equal((await entries.next()).done, false); await entries.return(undefined);
  assert.equal(tracked.calls.get("readdir"), 1); assert.equal(tracked.calls.get("releasedir"), 1);
  const first = core.destroy(); assert.equal(core.destroy(), first); await first;
  assert.equal(tracked.calls.get("destroy"), undefined);
  assert.equal((await fs.getattr(fs.root)).type, "directory");
  await assert.rejects(core.getattr(core.root), code("EBADF"));
});

test("abort after lookup and opendir acquisition retires exactly once", async () => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/dir"); const base = fs, controller = new AbortController(), reason = new Error("abort");
  const tracked = instrument(base, { lookup: async (...args) => { const value = await base.lookup(...args); controller.abort(reason); return value; } });
  const core = createMountFuseFileSystem([source("/", tracked.core)]);
  await assert.rejects(core.lookup(core.root, bytes("dir"), { signal: controller.signal }), error => error === reason);
  assert.equal(tracked.calls.get("forget"), 1); await core.destroy();
  const other = new AbortController(), trackedDir = instrument(base, { opendir: async (...args) => { const value = await base.opendir(...args); other.abort(reason); return value; } });
  const view = createMountFuseFileSystem([source("/", trackedDir.core)]);
  await assert.rejects(view.opendir(view.root, { signal: other.signal }), error => error === reason);
  assert.equal(trackedDir.calls.get("releasedir"), 1); await view.destroy();
});

test("release drains admitted reads and destroy closes admissions synchronously", async () => {
  const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/file", bytes("value")); const base = fs, started = deferred(), finish = deferred();
  const tracked = instrument(base, { read: async (...args) => { started.resolve(); await finish.promise; return base.read(...args); } });
  const core = createMountFuseFileSystem([source("/", tracked.core)]), entry = await core.lookup(core.root, bytes("file")), fh = await core.open(entry.ino);
  const reading = core.read(entry.ino, fh, 0n, 10); await started.promise;
  const closing = core.release(entry.ino, fh);
  await assert.rejects(core.read(entry.ino, fh, 0n, 1), code("EBADF"));
  const destroyed = core.destroy(); await assert.rejects(core.lookup(core.root, bytes("file")), code("EBADF"));
  assert.equal(tracked.calls.get("release"), undefined);
  finish.resolve(); assert.equal(text(await reading), "value"); await closing; await destroyed;
  assert.equal(tracked.calls.get("release"), 1); assert.equal(tracked.calls.get("forget"), 1);
});

test("explicit cleanup failure transfers ownership without destroy replay", async () => {
  const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/file", bytes("x")); const base = fs, failure = new Error("ambiguous");
  const tracked = instrument(base, { forget: async (...args) => { await base.forget(...args); throw failure; } });
  const core = createMountFuseFileSystem([source("/", tracked.core)]), entry = await core.lookup(core.root, bytes("file"));
  await assert.rejects(core.forget(entry.ino, 1), error => error === failure); await core.destroy();
  assert.equal(tracked.calls.get("forget"), 1);
});

test("suppressed abort cleanup failure is reported by destroy", async () => {
  const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/file", bytes("x")); const base = fs, cancelled = new Error("cancel"), cleanup = new Error("cleanup"), controller = new AbortController();
  const tracked = instrument(base, {
    lookup: async (...args) => { const entry = await base.lookup(...args); controller.abort(cancelled); return entry; },
    forget: async (...args) => { await base.forget(...args); throw cleanup; },
  });
  const core = createMountFuseFileSystem([source("/", tracked.core)]);
  await assert.rejects(core.lookup(core.root, bytes("file"), { signal: controller.signal }), error => error === cancelled);
  await assert.rejects(core.destroy(), error => error === cleanup); assert.equal(tracked.calls.get("forget"), 1);
});

test("malformed backend pages fail before publication", async () => {
  const fs = createMemoryFuseFileSystem(), base = fs;
  for (const page of [{ entries: [null], eof: true }, { entries: [], eof: false },
    { entries: [{ name: bytes(".."), type: "file", nextOffset: 1n }], eof: true },
    { entries: [{ name: bytes("a"), type: "file", nextOffset: 0n }], eof: true }]) {
    const bad = instrument(base, { readdir: async () => page as never });
    const core = createMountFuseFileSystem([source("/", bad.core)]);
    const dh = await core.opendir(core.root);
    await assert.rejects(core.readdir(core.root, dh, 0n, 1), code("EIO")); await core.destroy();
  }
});

test("unsupported or destroyed backing cores cannot expose a usable root", async () => {
  const fs = createMemoryFuseFileSystem(), base = fs;
  assert.throws(() => createMountFuseFileSystem([source("/", base), source("/bad", { ...base, readdir: undefined } as unknown as FuseFileSystem)]), code("ENOTSUP"));
  const core = createMountFuseFileSystem([source("/", base)]); await base.destroy();
  await assert.rejects(core.getattr(core.root), code("EBADF")); await assert.rejects(core.opendir(core.root), code("EBADF")); await core.destroy();
});

test("single-root and mounted symlinks stay within retained native domains", async () => {
  const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/target", bytes("value")); await symlinkFusePath(fs, "/target", "/link");
  const one = createMountFuseFileSystem([source("/", fs)]);
  assert.equal(text(await readFuseFile(one, "/link")), "value"); await one.destroy();
  const mounted = createMountFuseFileSystem([source("/", createMemoryFuseFileSystem()), source("/mnt", fs)]);
  assert.equal(text(await readFuseFile(mounted, "/mnt/link")), "value"); await mounted.destroy();
});

test("releasedir drains both queued reads and retains retired directory authority", async () => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/dir"); await writeFuseFile(fs, "/dir/a", bytes("a"));
  const base = fs, started = deferred(), finish = deferred();
  let first = true;
  const tracked = instrument(base, { readdir: async (...args) => {
    if (first) { first = false; started.resolve(); await finish.promise; }
    return base.readdir(...args);
  } });
  const core = createMountFuseFileSystem([source("/", tracked.core)]), entry = await core.lookup(core.root, bytes("dir")), dh = await core.opendir(entry.ino);
  await core.forget(entry.ino, 1);
  const reading = core.readdir(entry.ino, dh, 0n, 1); await started.promise;
  const queued = core.readdir(entry.ino, dh, 0n, 1), closing = core.releasedir(entry.ino, dh);
  await assert.rejects(core.readdir(entry.ino, dh, 0n, 1), code("EBADF"));
  assert.equal(tracked.calls.get("releasedir"), undefined);
  finish.resolve(); assert.deepEqual(await reading, await queued); await closing;
  assert.equal(tracked.calls.get("releasedir"), 1);
  await assert.rejects(core.getattr(entry.ino), code("EBADF")); await core.destroy();
});

test("metadata and access honor cancellation returned after a backing operation", async () => {
  const fs = createMemoryFuseFileSystem(), base = fs;
  for (const operation of ["getattr", "access"] as const) {
    const controller = new AbortController(), reason = new Error(operation);
    const tracked = instrument(base, operation === "getattr" ? {
      getattr: async (...args) => { const result = await base.getattr(...args); controller.abort(reason); return result; },
    } : { access: async (...args) => { await base.access(...args); controller.abort(reason); } });
    const core = createMountFuseFileSystem([source("/", tracked.core)]);
    await assert.rejects(operation === "getattr" ? core.getattr(core.root, undefined, { signal: controller.signal })
      : core.access(core.root, 0, { signal: controller.signal }), error => error === reason);
    await core.destroy();
  }
});

test("native mounts borrow cores and reject missing backing operations", async () => {
  const root = createMemoryFuseFileSystem(), inner = createMemoryFuseFileSystem();
  await writeFuseFile(inner, "/file", bytes("native"));
  const native = createMountFuseFileSystem([source("/", root), source("/mnt", inner)]);
  assert.equal(text(await readFuseFile(native, "/mnt/file")), "native");
  await native.destroy();
  await assert.rejects(native.getattr(native.root), code("EBADF"));
  assert.equal((await inner.getattr(inner.root)).type, "directory");
  for (const invalid of [null, { ...inner, readdir: undefined }]) {
    assert.throws(() => createMountFuseFileSystem([source("/", root), source("/bad", invalid as unknown as FuseFileSystem)]), code("ENOTSUP"));
  }
  await root.destroy(); await inner.destroy();
});

test("raw byte names are copied before asynchronous lookup and preserved in pages", async () => {
  const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/file", bytes("value")); const base = fs;
  const names: number[][] = [];
  const tracked = instrument(base, {
    lookup: async (parent, name, options) => { names.push([...name]); return base.lookup(parent, bytes("file"), options); },
    readdir: async () => ({ entries: [{ name: Uint8Array.of(255, 120), type: "file", nextOffset: 7n }], eof: true }),
  });
  const core = createMountFuseFileSystem([source("/", tracked.core)]), input = Uint8Array.of(255, 120);
  const finding = core.lookup(core.root, input); input.fill(1);
  const entry = await finding; assert.deepEqual(names, [[255, 120]]);
  const dh = await core.opendir(core.root), page = await core.readdir(core.root, dh, 0n, 1);
  assert.deepEqual([...page.entries[0]!.name], [255, 120]);
  await core.forget(entry.ino, 1); await core.destroy();
});

test("absolute links restart at mount root and explicit dotdot can leave the mount", async () => {
  const root = createMemoryFuseFileSystem(), fs = createMemoryFuseFileSystem();
  await writeFuseFile(root, "/file", bytes("outside")); await writeFuseFile(fs, "/file", bytes("inside"));
  await symlinkFusePath(fs, "/file", "/absolute"); await symlinkFusePath(fs, "..", "/escape");
  const core = createMountFuseFileSystem([source("/", root), source("/mnt", fs)]);
  try {
    assert.equal(text(await readFuseFile(core, "/mnt/absolute")), "inside");
    assert.equal(text(await readFuseFile(core, "/mnt/../file")), "outside");
    await assert.rejects(readFuseFile(core, "/mnt/escape/file"), code("EACCES"));
    const resolved = await resolveFusePath(core, "/mnt/absolute");
    assert.equal(text(resolved.canonicalPath.bytes()), "/mnt/file"); await resolved.forget();
  } finally { await core.destroy(); }
});

test("symlink domain locks cover original suffixes and nested mounts", async () => {
  const root = createMemoryFuseFileSystem(), fs = createMemoryFuseFileSystem(), nested = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/dir"); await symlinkFusePath(fs, "dir", "/link"); await symlinkFusePath(fs, "nested/file", "/direct");
  await writeFuseFile(nested, "/file", bytes("nested")); await symlinkFusePath(root, "/mnt/nested/file", "/cross");
  const core = createMountFuseFileSystem([source("/", root), source("/mnt", fs), source("/mnt/nested", nested)]);
  try {
    assert.equal(text(await readFuseFile(core, "/mnt/nested/file")), "nested");
    for (const path of ["/mnt/link/../nested/file", "/mnt/direct", "/cross"]) {
      await assert.rejects(readFuseFile(core, path), code("EACCES"));
    }
  } finally { await core.destroy(); }
});

test("same backing mounted twice preserves independent absolute-link roots", async () => {
  const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/file", bytes("value")); await symlinkFusePath(fs, "/file", "/link");
  const core = createMountFuseFileSystem([source("/", createMemoryFuseFileSystem()), source("/a", fs), source("/b", fs)]);
  try {
    const a = await resolveFusePath(core, "/a/link"), b = await resolveFusePath(core, "/b/link");
    assert.equal(text(a.canonicalPath.bytes()), "/a/file"); assert.equal(text(b.canonicalPath.bytes()), "/b/file");
    assert.notEqual(a.ino, b.ino); assert.notEqual(a.boundary, b.boundary);
    await Promise.all([a.forget(), b.forget()]);
  } finally { await core.destroy(); }
});

test("narrow retained grants clamp absolute links after ancestor rename", async () => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/dir");
  await writeFuseFile(fs, "/leaf", bytes("outside grant")); await writeFuseFile(fs, "/dir/leaf", bytes("inside grant")); await symlinkFusePath(fs, "/leaf", "/dir/link");
  const core = createMountFuseFileSystem([source("/", createMemoryFuseFileSystem()), source("/mnt", fs)]);
  try {
    const held = await resolveFusePath(core, "/mnt/dir"), dh = await core.opendir(held.ino); await held.forget();
    await renameFusePath(fs, "/dir", "/renamed"); await mkdirFusePath(fs, "/dir"); await writeFuseFile(fs, "/dir/leaf", bytes("replacement"));
    const resolved = await resolveFusePath(core, "/link", { root: held.ino }), fh = await core.open(resolved.ino);
    assert.equal(text(resolved.canonicalPath.bytes()), "/leaf");
    assert.equal(text(await core.read(resolved.ino, fh, 0n, 100)), "inside grant");
    await core.release(resolved.ino, fh); await resolved.forget(); await core.releasedir(held.ino, dh);
  } finally { await core.destroy(); }
});

test("nested core boundaries stay qualified and pinned while descendant lookups survive", async () => {
  const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/file", bytes("value")); await symlinkFusePath(fs, "/file", "/link");
  const inner = createMountFuseFileSystem([source("/", createMemoryFuseFileSystem()), source("/inner", fs)]);
  const core = createMountFuseFileSystem([source("/", createMemoryFuseFileSystem()), source("/outer", inner)]);
  try {
    assert.equal(text(await readFuseFile(core, "/outer/inner/link")), "value");
    const parent = await resolveFusePath(core, "/outer/inner"), child = await core.lookup(parent.ino, bytes("link"));
    assert.equal(child.boundary, parent.ino); assert.notEqual(child.boundary, inner.root);
    await parent.forget(); assert.equal((await core.getattr(child.boundary!)).type, "directory");
    const target = await resolveFusePath(core, "/link", { root: child.boundary! });
    assert.equal(text(target.canonicalPath.bytes()), "/file"); await target.forget();
    await core.forget(child.ino, 1);
    await assert.rejects(core.getattr(parent.ino), code("EBADF"));
  } finally { await core.destroy(); await inner.destroy(); }
});

test("parent forget retains in-flight descendant boundary acquisition", async () => {
  const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/file", bytes("value"));
  const inner = createMountFuseFileSystem([source("/", createMemoryFuseFileSystem()), source("/inner", fs)]);
  const started = deferred(), finish = deferred(); let delay = false;
  const tracked = instrument(inner, { lookup: async (...args) => { const result = await inner.lookup(...args); if (delay) { started.resolve(); await finish.promise; } return result; } });
  const core = createMountFuseFileSystem([source("/", tracked.core)]);
  const parent = await core.lookup(core.root, bytes("inner")); delay = true;
  const finding = core.lookup(parent.ino, bytes("file")); await started.promise;
  const forgetting = core.forget(parent.ino, 1); finish.resolve(); const child = await finding; await forgetting;
  assert.equal(child.boundary, parent.ino); assert.equal((await core.getattr(child.boundary!)).type, "directory");
  await core.forget(child.ino, 1); await core.destroy(); await inner.destroy();
});

test("unqualifiable backend boundary rejects and retires the acquired lookup", async () => {
  const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/file", bytes("x")); const base = fs;
  const tracked = instrument(base, { lookup: async (...args) => ({ ...await base.lookup(...args), boundary: {} as FuseInode }) });
  const core = createMountFuseFileSystem([source("/", tracked.core)]);
  await assert.rejects(core.lookup(core.root, bytes("file")), code("ENOTSUP")); assert.equal(tracked.calls.get("forget"), 1); await core.destroy();
});

test("abort during an admitted directory page closes iterator authority once", async () => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/dir"); await writeFuseFile(fs, "/dir/file", bytes("value"));
  const base = fs, controller = new AbortController(), reason = new Error("page abort");
  const tracked = instrument(base, { readdir: async (...args) => { const page = await base.readdir(...args); controller.abort(reason); return page; } });
  const core = createMountFuseFileSystem([source("/", tracked.core)]);
  const iterator = iterateFuseDirectory(core, "/dir", { signal: controller.signal });
  await assert.rejects(iterator.next(), error => error === reason);
  assert.equal(tracked.calls.get("releasedir"), 1); assert.equal(tracked.calls.get("forget"), 1);
  await core.destroy(); assert.equal(tracked.calls.get("releasedir"), 1); assert.equal(tracked.calls.get("forget"), 1);
});

for (const race of [false, true]) {
  test(`directory-only parent retains published child boundary through releasedir, race=${race}`, async () => {
    const { createDeviceFuseFileSystem } = await import("../src/fs/devices/fuse.js");
    const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/child", bytes("retained")); await symlinkFusePath(fs, "/child", "/link");
    const inner = createMountFuseFileSystem([source("/", createMemoryFuseFileSystem()), source("/inner", fs)]);
    const devices = createDeviceFuseFileSystem(inner), started = deferred(), finish = deferred();
    let delay = false;
    const tracked = instrument(devices, { lookup: async (...args) => {
      const entry = await devices.lookup(...args);
      if (delay) { started.resolve(); await finish.promise; }
      return entry;
    } });
    const core = createMountFuseFileSystem([source("/", tracked.core)]);
    try {
      const parent = await core.lookup(core.root, bytes("inner")), dh = await core.opendir(parent.ino);
      await core.forget(parent.ino, 1);
      delay = race;
      const finding = core.lookup(parent.ino, bytes("child"));
      let closing: Promise<void> | undefined;
      if (race) { await started.promise; closing = core.releasedir(parent.ino, dh); finish.resolve(); }
      const child = await finding;
      if (!closing) closing = core.releasedir(parent.ino, dh);
      await closing; delay = false;
      assert.equal(child.boundary, parent.ino);
      assert.equal(tracked.calls.get("releasedir") ?? 0, 0);
      assert.equal((await core.getattr(child.boundary!)).type, "directory");
      const resolved = await resolveFusePath(core, "/link", { root: child.boundary! }), fh = await core.open(resolved.ino);
      assert.equal(text(await core.read(resolved.ino, fh, 0n, 20)), "retained");
      await core.release(resolved.ino, fh); await resolved.forget(); await core.forget(child.ino, 1);
      await core.destroy(); assert.equal(tracked.calls.get("releasedir"), 1);
    } finally { finish.resolve(); await core.destroy(); await devices.destroy(); await inner.destroy(); }
  });
}

test("listing rejects a configured file mount root consistently with lookup", async () => {
  const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/file", bytes("file")); const backing = fs;
  const file = await backing.lookup(backing.root, bytes("file"));
  const fileRoot = { ...backing, root: file.ino };
  const core = createMountFuseFileSystem([source("/", createMemoryFuseFileSystem()), source("/bad", fileRoot)]);
  try {
    await assert.rejects(core.lookup(core.root, bytes("bad")), code("ENOTDIR"));
    const dh = await core.opendir(core.root);
    await assert.rejects(core.readdir(core.root, dh, 0n, 1), code("ENOTDIR"));
    await core.releasedir(core.root, dh);
  } finally { await core.destroy(); await backing.forget(file.ino, 1); await backing.destroy(); }
});

test("dependent boundaries preserve the original token when relookup returns a fresh inode", async () => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/dir"); await writeFuseFile(fs, "/dir/child", bytes("value"));
  const base = fs, aliases = new Map<FuseInode, { ino: FuseInode; references: number; opens: number }>();
  const backing = (ino: FuseInode) => aliases.get(ino)?.ino ?? ino;
  const retire = (ino: FuseInode) => { const held = aliases.get(ino); if (held && !held.references && !held.opens) aliases.delete(ino); };
  const tracked = instrument(base, {
    lookup: async (parent, name, options) => {
      const entry = await base.lookup(backing(parent), name, options);
      if (parent !== base.root) return { ...entry, boundary: parent };
      const ino = {} as FuseInode;
      aliases.set(ino, { ino: entry.ino, references: 1, opens: 0 });
      return { ...entry, ino, boundary: ino };
    },
    access: (ino, ...args) => base.access(backing(ino), ...args),
    getattr: (ino, ...args) => base.getattr(backing(ino), ...args),
    opendir: async (ino, options) => { const dh = await base.opendir(backing(ino), options); aliases.get(ino)!.opens++; return dh; },
    releasedir: async (ino, dh) => { await base.releasedir(backing(ino), dh); aliases.get(ino)!.opens--; retire(ino); },
    forget: async (ino, count) => {
      await base.forget(backing(ino), count);
      const held = aliases.get(ino); if (held) held.references -= count;
      retire(ino);
    },
  });
  const core = createMountFuseFileSystem([source("/", tracked.core)]);
  try {
    const original = await core.lookup(core.root, bytes("dir")), dh = await core.opendir(original.ino);
    await core.forget(original.ino, 1);
    const child = await core.lookup(original.ino, bytes("child"));
    await core.releasedir(original.ino, dh);
    const current = await core.lookup(core.root, bytes("dir"));
    assert.notEqual(original.ino, current.ino); assert.equal(child.boundary, original.ino);
    assert.equal((await core.getattr(child.boundary!)).type, "directory");
    assert.equal(tracked.calls.get("lookup"), 3); assert.equal(tracked.calls.get("opendir"), 1);
    const fresh = await core.lookup(current.ino, bytes("child"));
    assert.notEqual(fresh.ino, child.ino); assert.equal(fresh.boundary, current.ino);
    const alias = await core.lookup(current.ino, bytes("child")); assert.equal(alias.ino, fresh.ino);
    assert.equal(text(await readFuseFile(core, "/dir/child")), "value");
    await core.forget(fresh.ino, 2); await core.forget(current.ino, 1);
    assert.equal((await core.getattr(child.boundary!)).type, "directory");
    await core.forget(child.ino, 1); await core.destroy();
    assert.equal(tracked.calls.get("releasedir"), 1); assert.equal(aliases.size, 0);
  } finally { await core.destroy(); }
});

test("deferred boundary directory cleanup reports failure once without replay", async () => {
  const { createDeviceFuseFileSystem } = await import("../src/fs/devices/fuse.js");
  const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/child", bytes("value"));
  const inner = createMountFuseFileSystem([source("/", createMemoryFuseFileSystem()), source("/inner", fs)]);
  const devices = createDeviceFuseFileSystem(inner), failure = new Error("deferred directory release");
  const tracked = instrument(devices, { releasedir: async (...args) => { await devices.releasedir(...args); throw failure; } });
  const core = createMountFuseFileSystem([source("/", tracked.core)]);
  const parent = await core.lookup(core.root, bytes("inner")), dh = await core.opendir(parent.ino);
  await core.forget(parent.ino, 1);
  const child = await core.lookup(parent.ino, bytes("child")); await core.releasedir(parent.ino, dh);
  assert.equal(tracked.calls.get("releasedir") ?? 0, 0);
  await core.forget(child.ino, 1);
  await assert.rejects(core.destroy(), error => error === failure);
  await assert.rejects(core.destroy(), error => error === failure);
  assert.equal(tracked.calls.get("releasedir"), 1);
  await devices.destroy(); await inner.destroy();
});

test("borrowed mount roots never retain a closed directory handle for children", async () => {
  const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/child", bytes("value"));
  const tracked = instrument(fs), core = createMountFuseFileSystem([source("/", tracked.core)]);
  const child = await core.lookup(core.root, bytes("child")), dh = await core.opendir(core.root);
  await core.releasedir(core.root, dh); assert.equal(tracked.calls.get("releasedir"), 1);
  await core.forget(child.ino, 1); await core.destroy(); assert.equal(tracked.calls.get("releasedir"), 1);
});

test("closing the last directory owner rejects newly admitted inode operations", async () => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/dir"); await writeFuseFile(fs, "/dir/child", bytes("value"));
  const base = fs, started = deferred(), finish = deferred();
  const tracked = instrument(base, { readdir: async (...args) => { started.resolve(); await finish.promise; return base.readdir(...args); } });
  const core = createMountFuseFileSystem([source("/", tracked.core)]);
  const parent = await core.lookup(core.root, bytes("dir")), dh = await core.opendir(parent.ino); await core.forget(parent.ino, 1);
  const reading = core.readdir(parent.ino, dh, 0n, 1); await started.promise;
  const closing = core.releasedir(parent.ino, dh);
  await assert.rejects(core.lookup(parent.ino, bytes("child")), code("EBADF"));
  finish.resolve(); assert.equal(text((await reading).entries[0]!.name), "child"); await closing; await core.destroy();
});

test("evicted ordinal cursors replay high-bit cookies with stable ordering and bounded requests", async () => {
  const fs = createMemoryFuseFileSystem(), base = fs, high = 0x8000000000000000n;
  const offsets: bigint[] = [], requests: number[] = []; let total = 96;
  const tracked = instrument(base, { readdir: async (_ino, _dh, offset, maximum) => {
    offsets.push(offset); requests.push(maximum);
    const start = offset === 0n ? 0 : Number(offset - high), end = Math.min(total, start + maximum);
    return { entries: Array.from({ length: Math.max(0, end - start) }, (_, index) => {
      const current = start + index;
      return { name: bytes(current ? `n${current}` : "shadow"), type: "file" as const, nextOffset: high + BigInt(current + 1) };
    }), eof: end >= total };
  } });
  const core = createMountFuseFileSystem([source("/", tracked.core), source("/shadow", createMemoryFuseFileSystem())]);
  try {
    const dh = await core.opendir(core.root), names: string[] = []; let offset = 0n;
    for (;;) {
      const page = await core.readdir(core.root, dh, offset, 1);
      names.push(...page.entries.map(entry => text(entry.name)));
      for (const entry of page.entries) { assert.equal(entry.nextOffset, offset + 1n); offset = entry.nextOffset; }
      if (page.eof) break;
    }
    assert.deepEqual(names, ["shadow", ...Array.from({ length: 95 }, (_, index) => `n${index + 1}`)]);
    offsets.length = 0;
    assert.deepEqual((await core.readdir(core.root, dh, 2n, 3)).entries.map(entry => text(entry.name)), ["n2", "n3", "n4"]);
    assert.equal(offsets[0], 0n); assert.ok(offsets.some(value => value > high));
    const other = await core.opendir(core.root), differentlyPaged: string[] = []; offset = 0n;
    for (;;) {
      const page = await core.readdir(core.root, other, offset, 37);
      differentlyPaged.push(...page.entries.map(entry => text(entry.name)));
      if (page.eof) break;
      offset = page.entries.at(-1)!.nextOffset;
    }
    assert.deepEqual(differentlyPaged, names);
    await core.readdir(core.root, dh, 90n, 6);
    total = 1;
    await assert.rejects(core.readdir(core.root, dh, 20n, 1), code("EAGAIN"));
    total = 300;
    const fresh = await core.opendir(core.root), large = await core.readdir(core.root, fresh, 0n, Number.MAX_SAFE_INTEGER);
    assert.equal(large.entries.length, 300); assert.equal(large.eof, true);
    assert.ok(requests.every(maximum => maximum >= 0 && maximum <= 128));
  } finally { await core.destroy(); }
});

test("recent truncated-page seeks replay only the page prefix and read fresh entries", async () => {
  const base = createMemoryFuseFileSystem(), offsets: bigint[] = []; let revision = "old";
  const tracked = instrument(base, { readdir: async (_ino, _dh, offset, maximum) => {
    offsets.push(offset); const start = Number(offset), end = Math.min(128, start + maximum);
    return { entries: Array.from({ length: end - start }, (_, index) => ({
      name: bytes(`${revision}${start + index}`), type: "file" as const, nextOffset: BigInt(start + index + 1),
    })), eof: end === 128 };
  } });
  const core = createMountFuseFileSystem([source("/", tracked.core)]), dh = await core.opendir(core.root);
  try {
    await core.readdir(core.root, dh, 0n, 128); offsets.length = 0; revision = "new";
    const page = await core.readdir(core.root, dh, 37n, 2);
    assert.deepEqual(offsets, [0n, 37n]); assert.deepEqual(page.entries.map(entry => text(entry.name)), ["new37", "new38"]);
  } finally { await core.destroy(); }
});

for (const shadowed of [false, true]) {
  test(`raw cookie cycles are detected with bounded state across public pages, shadowed=${shadowed}`, async () => {
    const base = createMemoryFuseFileSystem(), first = 0x8000000000000001n, second = 0xffffffffffffffffn;
    const tracked = instrument(base, { readdir: async (_ino, _dh, offset, maximum) => maximum === 0 ? { entries: [], eof: false } : ({
      entries: [{ name: bytes(shadowed ? "loop" : "visible"), type: "file", nextOffset: offset === first ? second : first }], eof: false,
    }) });
    const core = createMountFuseFileSystem([source("/", tracked.core), ...(shadowed ? [source("/loop", createMemoryFuseFileSystem())] : [])]);
    const dh = await core.opendir(core.root);
    try {
      await assert.rejects(async () => {
        let offset = 0n;
        for (let count = 0; count < 8; count++) offset = (await core.readdir(core.root, dh, offset, 1)).entries[0]!.nextOffset;
      }, code("EIO"));
      assert.ok(tracked.calls.get("readdir")! <= 8);
    } finally { await core.destroy(); }
  });
}

test("synthetic pages and repeated cursors recheck retained-directory read authority", async () => {
  const base = createMemoryFuseFileSystem(), denied = Object.assign(new Error("read grant revoked"), { code: "EACCES" });
  let revoked = false;
  const tracked = instrument(base, { readdir: async (...args) => { if (revoked) throw denied; return base.readdir(...args); } });
  const core = createMountFuseFileSystem([source("/", tracked.core), source("/mount", createMemoryFuseFileSystem())]);
  const dh = await core.opendir(core.root);
  try {
    assert.equal(text((await core.readdir(core.root, dh, 0n, 1)).entries[0]!.name), "mount");
    revoked = true;
    assert.equal((await core.getattr(core.root)).type, "directory"); await core.access(core.root, 4);
    await assert.rejects(core.readdir(core.root, dh, 0n, 1), error => error === denied);
    await assert.rejects(core.readdir(core.root, dh, 1n, 1), error => error === denied);
  } finally { await core.destroy(); }
});

test("a boundary operation admitted during close survives its last dependent being forgotten", async () => {
  const { createDeviceFuseFileSystem } = await import("../src/fs/devices/fuse.js");
  const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/child", bytes("value"));
  const inner = createMountFuseFileSystem([source("/", createMemoryFuseFileSystem()), source("/inner", fs)]);
  const devices = createDeviceFuseFileSystem(inner), accessStarted = deferred(), accessFinish = deferred(), attrStarted = deferred(), attrFinish = deferred();
  let delayAccess = false, delayAttr = false;
  const tracked = instrument(devices, {
    access: async (...args) => { if (delayAccess) { accessStarted.resolve(); await accessFinish.promise; } return devices.access(...args); },
    getattr: async (...args) => { if (delayAttr) { attrStarted.resolve(); await attrFinish.promise; } return devices.getattr(...args); },
  });
  const core = createMountFuseFileSystem([source("/", tracked.core)]);
  try {
    const parent = await core.lookup(core.root, bytes("inner")), dh = await core.opendir(parent.ino);
    await core.forget(parent.ino, 1);
    const child = await core.lookup(parent.ino, bytes("child"));
    delayAccess = true;
    const accessing = core.access(parent.ino, 0); await accessStarted.promise;
    const closing = core.releasedir(parent.ino, dh);
    delayAttr = true;
    const reading = core.getattr(child.boundary!); await attrStarted.promise;
    await core.forget(child.ino, 1); accessFinish.resolve(); await accessing; await closing;
    assert.equal(tracked.calls.get("releasedir") ?? 0, 0);
    attrFinish.resolve(); assert.equal((await reading).type, "directory");
    await core.destroy(); assert.equal(tracked.calls.get("releasedir"), 1);
  } finally { accessFinish.resolve(); attrFinish.resolve(); await core.destroy(); await devices.destroy(); await inner.destroy(); }
});

test("backing name limits admit 765-byte names through lookup and directory pages", async () => {
  const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/file", bytes("value"));
  const base = fs, long = bytes("\u4e00".repeat(255)), seen: Uint8Array[] = [];
  const tracked = instrument(base, {
    lookup: async (parent, name, options) => { seen.push(new Uint8Array(name)); return base.lookup(parent, bytes("file"), options); },
    readdir: async () => ({ entries: [{ name: long, type: "file", nextOffset: 1n }], eof: true }),
  });
  const core = createMountFuseFileSystem([source("/", tracked.core)]);
  try {
    assert.equal(long.length, 765);
    const entry = await core.lookup(core.root, long); assert.deepEqual(seen, [long]);
    const dh = await core.opendir(core.root), page = await core.readdir(core.root, dh, 0n, 1);
    assert.deepEqual(page.entries[0]!.name, long); await core.forget(entry.ino, 1);
  } finally { await core.destroy(); }
});

for (const kind of ["file", "directory"] as const) {
  test(`parallel ${kind} cleanup never waits on another cleanup while retaining its own pin`, async () => {
    const fs = createMemoryFuseFileSystem();
    if (kind === "file") await writeFuseFile(fs, "/held", bytes("value")); else await mkdirFusePath(fs, "/held");
    const base = fs, started = deferred(), finish = deferred(); let releases = 0, secondClosed = false;
    const tracked = instrument(base, kind === "file" ? {
      release: async (...args) => { if (++releases === 1) { started.resolve(); await finish.promise; } await base.release(...args); },
    } : {
      releasedir: async (...args) => { if (++releases === 1) { started.resolve(); await finish.promise; } await base.releasedir(...args); },
    });
    const core = createMountFuseFileSystem([source("/", tracked.core)]);
    try {
      const entry = await core.lookup(core.root, bytes("held"));
      const open = () => kind === "file" ? core.open(entry.ino) : core.opendir(entry.ino);
      const close = (handle: FuseFileHandle | FuseDirectoryHandle) => kind === "file"
        ? core.release(entry.ino, handle as FuseFileHandle) : core.releasedir(entry.ino, handle as FuseDirectoryHandle);
      const first = await open(), second = await open(); await core.forget(entry.ino, 1);
      const closingFirst = close(first); await started.promise;
      const closingSecond = close(second).then(() => { secondClosed = true; });
      await new Promise<void>(resolve => setImmediate(resolve));
      assert.equal(secondClosed, true); assert.equal(releases, 2);
      await assert.rejects(core.getattr(entry.ino), code("EBADF"));
      finish.resolve(); await closingFirst; await closingSecond;
    } finally { finish.resolve(); await core.destroy(); }
  });
}


test("last file release preserves admitted inode operations with retained lookup authority", async () => {
  const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/file", bytes("value"));
  const base = fs, started = deferred(), finish = deferred(); let delay = false, closed = false;
  const tracked = instrument(base, { getattr: async (...args) => {
    if (delay) { started.resolve(); await finish.promise; }
    return base.getattr(...args);
  } });
  const core = createMountFuseFileSystem([source("/", tracked.core)]);
  try {
    const entry = await core.lookup(core.root, bytes("file")), fh = await core.open(entry.ino); await core.forget(entry.ino, 1);
    delay = true;
    const reading = core.getattr(entry.ino); await started.promise;
    const closing = core.release(entry.ino, fh).then(() => { closed = true; });
    await closing;
    assert.equal(closed, true); assert.equal(tracked.calls.get("release"), 1);
    await assert.rejects(core.getattr(entry.ino), code("EBADF"));
    finish.resolve(); assert.equal((await reading).size, 5n); await closing;
    await assert.rejects(core.getattr(entry.ino), code("EBADF")); assert.equal(tracked.calls.get("release"), 1);
  } finally { finish.resolve(); await core.destroy(); }
});
