import { readFuseFile, writeFuseFile, statFusePath } from "@poe-code/safe-fs/core";
import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, createReadOnlyFuseFileSystem, createQuotaFuseFileSystem, FileSystemQuotaError, type FuseFileSystem } from "@poe-code/safe-fs/core";
import { createDeviceFuseFileSystem, createMountFuseFileSystem, scopeFuseFileSystem } from "@poe-code/safe-fs/runtime-core";
import { FsError, type InvocationCleanup } from "../../src/contracts/index.js";
import { bindFileOutputBudget, openFileOutput } from "../../src/contracts/filesystem-output.js";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

function filesystem(hooks: (native: FuseFileSystem) => Partial<FuseFileSystem>) {
  const backing = createMemoryFuseFileSystem();
  const native = backing;
  const overrides = hooks(native);
  const fs = new Proxy(native, { get(target, key) {
    if (Object.hasOwn(overrides, key)) return Reflect.get(overrides, key);
    const member: unknown = Reflect.get(target, key, target);
    return typeof member === "function" ? member.bind(target) : member;
  } });
  return { fs, backing };
}

for (const reason of [undefined, null, false, 0, "", new Error("output failed"), new FsError("EIO"), new FsError("EIO", { path: "/existing" })]) {
  for (const after of [false, true]) test(`native output preserves ${String(reason)} failure ${after ? "after" : "before"} acquisition`, async () => {
    let creates = 0, writes = 0, releases = 0;
    const { fs } = filesystem(native => ({
      async create(...args) { creates++; if (!after) throw reason; return native.create!(...args); },
      async write() { writes++; throw reason; },
      async release(...args) { releases++; await native.release(...args); },
    }));
    const context = { fs, signal: new AbortController().signal };
    if (after) {
      const target = await openFileOutput(context, "/out", { flag: "w" });
      await assert.rejects(target.sink.write(Uint8Array.of(1)), error => error === reason);
      await assert.rejects(target.finish(), error => error === reason);
      await target.abort(reason);
    } else await assert.rejects(openFileOutput(context, "/out", { flag: "w" }), error => {
      if (reason instanceof FsError && reason.path === undefined) {
        assert.ok(error instanceof FsError);
        assert.equal(error.code, reason.code);
        assert.equal(error.path, "/out");
        assert.equal(error.message, `${reason.message} '/out'`);
        assert.equal(error.cause, reason);
      } else assert.equal(error, reason);
      return true;
    });
    assert.equal(creates, 1);
    assert.equal(writes, Number(after));
    assert.equal(releases, Number(after));
  });
}

test("native writes are bounded and wait for consumption before advancing", async () => {
  const received = deferred(), release = deferred();
  const lengths: number[] = [];
  const { fs } = filesystem(() => ({ async write(_ino, _fh, _offset, bytes) {
    lengths.push(bytes.length);
    if (lengths.length === 1) { received.resolve(); await release.promise; }
    return bytes.length;
  } }));
  const target = await openFileOutput({ fs, signal: new AbortController().signal }, "/out", { flag: "w" });
  let written = false;
  const writing = target.sink.write(new Uint8Array(12 * 1024 * 1024 + 3392)).then(() => { written = true; });
  await received.promise;
  assert.equal(written, false);
  assert.deepEqual(lengths, [4 * 1024 * 1024]);
  release.resolve();
  await writing;
  await target.finish();
  assert.deepEqual(lengths, [4 * 1024 * 1024, 4 * 1024 * 1024, 4 * 1024 * 1024, 3392]);
});

test("abort and registered cleanup join admitted writer cleanup", async () => {
  const received = deferred(), canceled = deferred(), release = deferred();
  const controller = new AbortController();
  const reason = new Error("caller aborted");
  let cleanup!: InvocationCleanup;
  let joined = false;
  const { fs } = filesystem(() => ({ async write(_ino, _fh, _offset, _bytes, options) {
    try {
      const interrupted = new Promise<void>(resolve => options!.signal!.addEventListener("abort", () => { canceled.resolve(); resolve(); }, { once: true }));
      received.resolve();
      await interrupted;
      options!.signal!.throwIfAborted();
      return 0;
    } finally { await release.promise; joined = true; }
  } }));
  const target = await openFileOutput({ fs, signal: controller.signal, registerCleanup: callback => { cleanup = callback; } }, "/out", { flag: "w" });
  const writing = assert.rejects(target.sink.write(Uint8Array.of(1)), error => error === reason);
  await received.promise;
  controller.abort(reason);
  await canceled.promise;
  let closed = false;
  const closing = Promise.resolve(cleanup()).then(() => { closed = true; });
  await Promise.resolve();
  assert.equal(closed, false);
  assert.equal(joined, false);
  release.resolve();
  await Promise.all([writing, closing]);
  assert.equal(joined, true);
});

test("concurrent native sink writes preserve invocation order", async () => {
  const { fs, backing } = filesystem(() => ({}));
  const target = await openFileOutput({ fs, signal: new AbortController().signal }, "/out", { flag: "w" });
  await Promise.all([target.sink.write(Uint8Array.of(1)), target.sink.write(Uint8Array.of(2))]);
  await target.finish();
  assert.deepEqual(await readFuseFile(backing, "/out"), Uint8Array.of(1, 2));
});

for (const flag of ["w", "a", "wx"] as const) test(`native ${flag} creation forwards initial mode with cleanup enrolled first`, async () => {
  let cleanup: InvocationCleanup | undefined;
  const { fs, backing } = filesystem(native => ({ async create(parent, name, options) {
    assert.ok(cleanup);
    assert.equal(options.flag, flag);
    assert.equal(options.mode, 0o600);
    return native.create!(parent, name, options);
  } }));
  const target = await openFileOutput({ fs, signal: new AbortController().signal, registerCleanup: callback => { cleanup = callback; } }, "/out", { flag, mode: 0o600 });
  await target.sink.write(Uint8Array.of(0, 255, 1));
  await target.finish();
  await cleanup!();
  assert.deepEqual(await readFuseFile(backing, "/out"), Uint8Array.of(0, 255, 1));
  assert.equal((await statFusePath(backing, "/out")).mode! & 0o777, 0o600);
});

test("exclusive collisions preserve bytes and mode without probing target write access", async () => {
  const { fs, backing } = filesystem(native => ({ async access(ino, mask, options) {
    if (ino !== native.root) assert.notEqual(mask & 2, 2, "exclusive collision must not require target write access");
    await native.access(ino, mask, options);
  } }));
  await writeFuseFile(backing, "/out", Uint8Array.of(7, 8), { mode: 0o444 });
  await assert.rejects(openFileOutput({ fs, signal: new AbortController().signal }, "/out", { flag: "wx", mode: 0o600 }), { code: "EEXIST" });
  assert.deepEqual(await readFuseFile(backing, "/out"), Uint8Array.of(7, 8));
  assert.equal((await statFusePath(backing, "/out")).mode! & 0o777, 0o444);
});

for (const flag of ["w", "a", "wx"] as const) test(`missing native create refuses ${flag} before mutation`, async () => {
  const backing = createMemoryFuseFileSystem();
  let mutations = 0;
  const fs = new Proxy(backing, { get(target, key) {
    if (key === "create") return undefined;
    if (key === "write" || key === "append" || key === "setattr") return () => { mutations++; assert.fail("unavailable creation"); };
    const member: unknown = Reflect.get(target, key, target);
    return typeof member === "function" ? member.bind(target) : member;
  } });
  await assert.rejects(openFileOutput({ fs, signal: new AbortController().signal }, "/out", { flag }), { code: "ENOTSUP" });
  assert.equal(mutations, 0);
  await assert.rejects(statFusePath(backing, "/out"), { code: "ENOENT" });
});

for (const flag of ["w", "a", "wx"] as const) for (const existing of [false, true]) test(`missing native ${flag === "a" ? "append" : "write"} refuses ${flag} before acquisition, existing ${existing}`, async () => {
  const backing = createMemoryFuseFileSystem();
  if (existing) await writeFuseFile(backing, "/out", Uint8Array.of(7, 8), { mode: 0o640 });
  let attempts = 0;
  const missing = flag === "a" ? "append" : "write";
  const fs = new Proxy(backing, { get(target, key) {
    if (key === missing) return undefined;
    if (["create", "open", "write", "append", "setattr"].includes(String(key))) return () => { attempts++; assert.fail("unsupported output acquired or mutated a file"); };
    const member: unknown = Reflect.get(target, key, target);
    return typeof member === "function" ? member.bind(target) : member;
  } });
  await assert.rejects(openFileOutput({ fs, signal: new AbortController().signal }, "/out", { flag }), { code: "ENOTSUP" });
  assert.equal(attempts, 0);
  if (existing) {
    assert.deepEqual(await readFuseFile(backing, "/out"), Uint8Array.of(7, 8));
    assert.equal((await statFusePath(backing, "/out")).mode! & 0o777, 0o640);
  } else await assert.rejects(statFusePath(backing, "/out"), { code: "ENOENT" });
});

test("exclusive ENOTSUP never retries creation", async () => {
  let attempts = 0;
  const { fs } = filesystem(() => ({ async create() { attempts++; throw new FsError("ENOTSUP"); } }));
  await assert.rejects(openFileOutput({ fs, signal: new AbortController().signal }, "/out", { flag: "wx" }), { code: "ENOTSUP" });
  assert.equal(attempts, 1);
});

test("exclusive output charges counted budget before payload consumption", async () => {
  let received = 0, reserved = 0;
  const reason = new Error("shared output allowance exhausted");
  const { fs } = filesystem(() => ({ async write(_ino, _fh, _offset, bytes) { received += bytes.length; return bytes.length; } }));
  const cleanups: InvocationCleanup[] = [];
  const context = { fs, signal: new AbortController().signal, registerCleanup: (cleanup: InvocationCleanup) => { cleanups.push(cleanup); } };
  bindFileOutputBudget(context, sink => sink, async (chunk, write) => {
    if (reserved + chunk.length > 2) throw reason;
    reserved += chunk.length;
    return write();
  });
  const target = await openFileOutput(context, "/out", { flag: "wx", mode: 0o600 });
  await target.sink.write(Uint8Array.of(1, 2));
  await assert.rejects(target.sink.write(Uint8Array.of(3)), error => error === reason);
  await target.abort(reason);
  for (const cleanup of cleanups) await cleanup();
  assert.equal(received, 2);
  assert.equal(reserved, 2);
});

test("exclusive native output keeps quota enforcement", async () => {
  const backing = createMemoryFuseFileSystem();
  const fs = createQuotaFuseFileSystem((backing), { maxBytes: 2 });
  const context = { fs, signal: new AbortController().signal };
  const target = await openFileOutput(context, "/out", { flag: "wx", mode: 0o600 });
  await target.sink.write(Uint8Array.of(1, 2));
  await target.finish();
  assert.equal((await statFusePath(backing, "/out")).mode! & 0o777, 0o600);
  const excessive = await openFileOutput(context, "/extra", { flag: "wx", mode: 0o600 });
  await assert.rejects(excessive.sink.write(Uint8Array.of(3)), FileSystemQuotaError);
  await assert.rejects(excessive.finish(), FileSystemQuotaError);
  await excessive.abort(new Error("finished failed output"));
  assert.deepEqual(await readFuseFile(backing, "/out"), Uint8Array.of(1, 2));
  assert.equal((await statFusePath(backing, "/extra")).size, 0n);
});

for (const wrapper of ["device", "mount", "scoped"] as const) for (const flag of ["w", "a", "wx"] as const) for (const existing of [false, true]) {
  test(`${wrapper} rejects missing ${flag === "a" ? "append" : "write"} at selected native core before mutation, existing ${existing}`, async () => {
    const backing = createMemoryFuseFileSystem();
    if (existing) await writeFuseFile(backing, "/out", Uint8Array.of(7, 8));
    let acquired = 0;
    const native = { ...backing,
      async open(...args: Parameters<FuseFileSystem["open"]>) { acquired++; return backing.open(...args); },
      async create(...args: Parameters<NonNullable<FuseFileSystem["create"]>>) { acquired++; return backing.create!(...args); },
    };
    delete native[flag === "a" ? "append" : "write"];
    const fs = wrapper === "device" ? createDeviceFuseFileSystem(native)
      : wrapper === "mount" ? createMountFuseFileSystem([{ path: "/", core: native, readOnly: false }])
      : scopeFuseFileSystem(native, () => {}, new AbortController().signal);
    try {
      await assert.rejects(openFileOutput({ fs, signal: new AbortController().signal }, "/out", { flag }), { code: wrapper === "device" && existing && flag === "wx" ? "EEXIST" : "ENOTSUP" });
      assert.equal(acquired, 0);
      if (existing) assert.deepEqual(await readFuseFile(backing, "/out"), Uint8Array.of(7, 8));
      else await assert.rejects(statFusePath(backing, "/out"), { code: "ENOENT" });
    } finally { await fs.destroy(); }
  });
}

for (const flag of ["w", "a", "wx"] as const) test(`read-only output preserves EROFS over absent backing writer for ${flag}`, async () => {
  const backing = createMemoryFuseFileSystem();
  delete backing.write;
  delete backing.append;
  const fs = scopeFuseFileSystem(createReadOnlyFuseFileSystem(backing), () => {}, new AbortController().signal);
  try {
    await assert.rejects(openFileOutput({ fs, signal: new AbortController().signal }, "/out", { flag }), { code: "EROFS" });
    await assert.rejects(statFusePath(backing, "/out"), { code: "ENOENT" });
  } finally { await fs.destroy(); }
});

for (const wrapper of ["device", "mount", "scoped"] as const) test(`${wrapper} rejects invalid requested payload operations before acquisition`, async () => {
  const backing = createMemoryFuseFileSystem();
  let acquired = 0;
  const native = { ...backing,
    async open(...args: Parameters<FuseFileSystem["open"]>) { acquired++; return backing.open(...args); },
    async create(...args: Parameters<NonNullable<FuseFileSystem["create"]>>) { acquired++; return backing.create!(...args); },
  };
  const fs = wrapper === "device" ? createDeviceFuseFileSystem(native)
    : wrapper === "mount" ? createMountFuseFileSystem([{ path: "/", core: native, readOnly: false }])
    : scopeFuseFileSystem(native, () => {}, new AbortController().signal);
  try {
    await assert.rejects(async () => fs.open(fs.root, { writeOperation: "destroy" as never }), { code: "EINVAL" });
    await assert.rejects(async () => fs.create!(fs.root, new TextEncoder().encode("out"), { flag: "w", writeOperation: "destroy" as never }), { code: "EINVAL" });
    assert.equal(acquired, 0);
    await assert.rejects(statFusePath(backing, "/out"), { code: "ENOENT" });
  } finally { await fs.destroy(); }
});
