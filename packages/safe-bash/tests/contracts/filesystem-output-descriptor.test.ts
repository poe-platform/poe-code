import { readFuseFile, removeFusePath, renameFusePath, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, FsError, type FuseFileSystem, type FsOptions } from "@poe-code/safe-fs";
import type { InvocationCleanup } from "../../src/contracts/command.js";
import type { CommandFileDescriptor } from "../../src/contracts/filesystem-descriptor.js";
import { bindFileOutputBudget, openFileOutput } from "../../src/contracts/filesystem-output.js";
import { addAbortSignalWaiter, createManagedControlController } from "../../src/fs/creation-mask.js";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

function owner(overrides: (fs: FuseFileSystem) => Partial<FuseFileSystem> = () => ({})) {
  const backing = createMemoryFuseFileSystem();
  const native = backing;
  const hooks = overrides(native);
  const fs = new Proxy(native, { get(target, key) {
    if (Object.hasOwn(hooks, key)) return Reflect.get(hooks, key);
    const value: unknown = Reflect.get(target, key, target);
    return typeof value === "function" ? value.bind(target) : value;
  } });
  const controller = new AbortController();
  const cleanups: InvocationCleanup[] = [];
  return { fs, backing, controller, signal: controller.signal, cleanups,
    registerCleanup: (cleanup: InvocationCleanup) => { cleanups.push(cleanup); },
    drain: () => Promise.allSettled(cleanups.map(async cleanup => cleanup())),
  };
}

test("descriptor output forwards managed cancellation and preserves sibling waiters", async () => {
  const controller = createManagedControlController();
  const observed: unknown[] = [];
  addAbortSignalWaiter(controller.signal, reason => observed.push(reason));
  const output = await openFileOutput({ fs: createMemoryFuseFileSystem(), signal: controller.signal }, "/out", { flag: "w" });
  const forwarded: unknown[] = [];
  addAbortSignalWaiter(output.signal, reason => forwarded.push(reason));
  controller.abort(false);
  await assert.rejects(output.finish(), reason => reason === false);
  assert.deepEqual(observed, [false]);
  assert.deepEqual(forwarded, [false]);
});

for (const reason of [false, 0, "", null]) {
  test(`explicit cleanup priority separates settled output from operation cancellation ${String(reason)}`, async () => {
    const context = owner();
    const priority = new AbortController();
    const target = await openFileOutput({ ...context, cleanupFailurePrioritySignal: priority.signal }, "/out", { flag: "w" });
    await target.sink.write(Uint8Array.of(1));
    await target.finish();
    context.controller.abort(reason);
    assert.deepEqual(await context.drain(), [{ status: "fulfilled", value: undefined }]);
    await assert.rejects(target.descriptor.getattr(), error => Object.is(error, reason));
  });

  for (const acknowledged of [false, true]) test(`explicit cleanup priority preserves actual release failure ${String(reason)}, acknowledged=${acknowledged}`, async () => {
    const context = owner(fs => ({ async release(...args) { await fs.release(...args); throw reason; } }));
    const priority = new AbortController();
    const target = await openFileOutput({ ...context, cleanupFailurePrioritySignal: priority.signal }, "/out", { flag: "w" });
    await assert.rejects(target.finish(), error => Object.is(error, reason));
    if (acknowledged) assert.equal(target.descriptor.acknowledgeReleaseFailure(reason), true);
    context.controller.abort(new Error("operation ended"));
    assert.deepEqual(await context.drain(), [acknowledged ? { status: "fulfilled", value: undefined } : { status: "rejected", reason }]);
    await assert.rejects(target.descriptor.release(), error => Object.is(error, reason));
  });

  test(`explicit cleanup priority keeps root cancellation ${String(reason)} above release failure`, async () => {
    const context = owner(fs => ({ async release(...args) { await fs.release(...args); throw new Error("release failed"); } }));
    const priority = new AbortController();
    const target = await openFileOutput({ ...context, cleanupFailurePrioritySignal: priority.signal }, "/out", { flag: "w" });
    priority.abort(reason);
    context.controller.abort(new Error("operation ended"));
    assert.deepEqual(await context.drain(), [{ status: "rejected", reason }]);
    await assert.rejects(target.descriptor.release(), { message: "release failed" });
  });
}

const operations: { name: string; invoke(descriptor: CommandFileDescriptor, options: FsOptions): Promise<unknown> }[] = [
  { name: "getattr", invoke: (descriptor, options) => descriptor.getattr(options) },
  { name: "read", invoke: (descriptor, options) => descriptor.read(0n, 1, options) },
  { name: "write", invoke: (descriptor, options) => descriptor.write(0n, Uint8Array.of(1), options) },
  { name: "append", invoke: (descriptor, options) => descriptor.append(Uint8Array.of(1), options) },
  { name: "setattr", invoke: (descriptor, options) => descriptor.setattr({ size: 0n }, options) },
  { name: "flush", invoke: (descriptor, options) => descriptor.flush(options) },
  { name: "fsync", invoke: (descriptor, options) => descriptor.fsync(false, options) },
  { name: "data fsync", invoke: (descriptor, options) => descriptor.fsync(true, options) },
  { name: "seekEnd", invoke: (descriptor, options) => descriptor.seekEnd(options) },
  { name: "fileInfo", invoke: (descriptor, options) => descriptor.fileInfo(options) },
];

for (const operation of operations) {
  test(`exposed ${operation.name} captures local signal once and keeps root cancellation first`, async () => {
    const context = owner();
    const target = await openFileOutput(context, "/out", { flag: "w" });
    const controller = new AbortController();
    controller.abort(0);
    let reads = 0;
    const options = { get signal() { reads++; return controller.signal; } };
    await assert.rejects(operation.invoke(target.descriptor, options), error => error === 0);
    assert.equal(reads, 1);
    await target.finish();
    await assert.rejects(operation.invoke(target.descriptor, options), error => error === 0);
    assert.equal(reads, 2);
    context.controller.abort(false);
    await assert.rejects(operation.invoke(target.descriptor, options), error => error === false);
    assert.equal(reads, 3);
    await context.drain();
  });

  test(`exposed ${operation.name} checks owner cancellation before local cancellation`, async () => {
    const context = owner();
    const target = await openFileOutput(context, "/out", { flag: "w" });
    await target.abort(undefined);
    const controller = new AbortController();
    controller.abort(false);
    await assert.rejects(operation.invoke(target.descriptor, { signal: controller.signal }), error => error === target.signal.reason);
    await assert.rejects(target.finish(), error => error === undefined);
    await context.drain();
  });
}

test("an admitted getattr reads the caller signal getter once", async () => {
  const context = owner();
  const target = await openFileOutput(context, "/out", { flag: "w" });
  let reads = 0;
  const controller = new AbortController();
  assert.equal((await target.descriptor.getattr({ get signal() { reads++; return controller.signal; } })).size, 0n);
  assert.equal(reads, 1);
  await target.finish();
});

test("queued operation cancellation does not cancel the retained sink drain", async () => {
  const entered = deferred(), release = deferred();
  let stats = 0;
  const context = owner(fs => ({
    async write(ino, fh, offset, bytes, options) { entered.resolve(); await release.promise; return fs.write!(ino, fh, offset, bytes.subarray(0, 1), options); },
    async getattr(...args) { stats++; return fs.getattr(...args); },
  }));
  const target = await openFileOutput(context, "/out", { flag: "w" });
  const initial = stats;
  const writing = target.sink.write(Uint8Array.of(1, 2));
  await entered.promise;
  const controller = new AbortController();
  const rejected = assert.rejects(target.descriptor.getattr({ signal: controller.signal }), error => error === null);
  controller.abort(null);
  const finishing = target.finish();
  release.resolve();
  await Promise.all([writing, rejected, finishing]);
  assert.equal(stats, initial);
  assert.deepEqual(await readFuseFile(context.backing, "/out"), Uint8Array.of(1, 2));
});

test("descriptor output retains renamed and unlinked inode authority", async () => {
  const context = owner();
  const target = await openFileOutput(context, "/out", { flag: "w" });
  const original = target.descriptor.ino;
  await target.sink.write(Uint8Array.of(97));
  await renameFusePath(context.backing, "/out", "/moved");
  await target.sink.write(Uint8Array.of(98));
  assert.equal(target.descriptor.ino, original);
  assert.equal((await target.descriptor.getattr()).size, 2n);
  await assert.rejects(target.descriptor.read(0n, 1), { code: "EBADF" });
  await removeFusePath(context.backing, "/moved");
  await writeFuseFile(context.backing, "/out", Uint8Array.of(9));
  await target.sink.write(Uint8Array.of(99));
  assert.equal((await target.descriptor.getattr()).size, 3n);
  await target.finish();
  assert.deepEqual(await readFuseFile(context.backing, "/out"), Uint8Array.of(9));
  await assert.rejects(target.descriptor.getattr(), { code: "EBADF" });
  await assert.rejects(target.sink.write(Uint8Array.of(99)), { code: "EBADF" });
  assert.deepEqual((await context.drain()).map(result => result.status), ["fulfilled"]);
});

for (const flag of ["w", "a", "wx"] as const) test(`native output forwards ${flag} and initial mode`, async () => {
  let creates = 0;
  const context = owner(fs => ({ async create(parent, name, options) {
    creates++;
    assert.equal(options.access, "write");
    assert.equal(options.flag, flag);
    assert.equal(options.mode, 0o640);
    return fs.create!(parent, name, options);
  } }));
  const target = await openFileOutput(context, "/out", { flag, mode: 0o640 });
  await target.sink.write(Uint8Array.of(2));
  await target.finish();
  assert.equal(creates, 1);
  assert.deepEqual(await readFuseFile(context.backing, "/out"), Uint8Array.of(2));
  assert.equal((await statFusePath(context.backing, "/out")).mode! & 0o777, 0o640);
});

test("exclusive descriptor output refuses a collision without changing its bytes", async () => {
  const context = owner();
  await writeFuseFile(context.backing, "/out", Uint8Array.of(8));
  await assert.rejects(openFileOutput(context, "/out", { flag: "wx" }), { code: "EEXIST" });
  assert.deepEqual(await readFuseFile(context.backing, "/out"), Uint8Array.of(8));
});

test("invalid output flags reject before acquisition", async () => {
  const context = owner();
  await assert.rejects(openFileOutput(context, "/out", { flag: "invalid" as "w" }), TypeError);
  await assert.rejects(statFusePath(context.backing, "/out"), { code: "ENOENT" });
});

test("append follows retained EOF after rename and another append", async () => {
  const context = owner();
  await writeFuseFile(context.backing, "/out", Uint8Array.of(1));
  const target = await openFileOutput(context, "/out", { flag: "a" });
  await renameFusePath(context.backing, "/out", "/moved");
  await target.sink.write(Uint8Array.of(2));
  await writeFuseFile(context.backing, "/moved", Uint8Array.of(3), {flag:'a'});
  await target.sink.write(Uint8Array.of(4));
  await target.finish();
  assert.deepEqual(await readFuseFile(context.backing, "/moved"), Uint8Array.of(1, 2, 3, 4));
});

test("descriptor payload forwarding is bounded to 4 MiB", async () => {
  const lengths: number[] = [];
  const context = owner(fs => ({ async write(ino, fh, offset, bytes, options) {
    lengths.push(bytes.length); return fs.write!(ino, fh, offset, bytes, options);
  } }));
  const bytes = Uint8Array.from({ length: 8 * 1024 * 1024 + 1 }, (_, index) => index % 256);
  const target = await openFileOutput(context, "/out", { flag: "w" });
  await target.sink.write(bytes);
  await target.finish();
  assert.deepEqual(lengths, [4 * 1024 * 1024, 4 * 1024 * 1024, 1]);
  assert.deepEqual(await readFuseFile(context.backing, "/out"), bytes);
});

test("sink-only budget enrollment refuses native writes before creation", async () => {
  const context = owner();
  bindFileOutputBudget(context, sink => sink);
  await assert.rejects(openFileOutput(context, "/out", { flag: "w" }), { code: "ENOTSUP" });
  await assert.rejects(statFusePath(context.backing, "/out"), { code: "ENOENT" });
});

for (const failed of [false, true]) test(`counted partial writes preserve reservation when outcome is unknown=${failed}`, async () => {
  const reason = new Error("unknown partial write");
  const offsets: bigint[] = [];
  const context = owner(fs => ({ async write(ino, fh, offset, bytes, options) {
    offsets.push(offset);
    const count = await fs.write!(ino, fh, offset, bytes.subarray(0, 2), options);
    if (failed) throw reason;
    return count;
  } }));
  let charged = 0;
  bindFileOutputBudget(context, () => { assert.fail("sink double charge"); }, async (bytes, write) => {
    charged += bytes.length;
    const count = await write();
    charged -= bytes.length - count;
    return count;
  });
  const target = await openFileOutput(context, "/out", { flag: "w" });
  const writing = target.sink.write(Uint8Array.of(0, 255, 1, 128, 2));
  if (failed) {
    await assert.rejects(writing, error => error === reason);
    await assert.rejects(target.finish(), error => error === reason);
  } else { await writing; await target.finish(); }
  assert.equal(charged, 5);
  assert.deepEqual(offsets, failed ? [0n] : [0n, 2n, 4n]);
  assert.deepEqual(await readFuseFile(context.backing, "/out"), failed ? Uint8Array.of(0, 255) : Uint8Array.of(0, 255, 1, 128, 2));
});

for (const count of [0, -1, 1.5, NaN, Infinity, 4]) test(`descriptor output refuses nonprogress or invalid count ${count}`, async () => {
  let writes = 0;
  const context = owner(() => ({ async write() { writes++; return count; } }));
  const target = await openFileOutput(context, "/out", { flag: "w" });
  let failure: unknown;
  await assert.rejects(target.sink.write(Uint8Array.of(1, 2, 3)), error => { failure = error; return error instanceof FsError && error.code === "EIO"; });
  await assert.rejects(target.finish(), error => error === failure);
  assert.equal(writes, 1);
  await target.abort(failure);
});

for (const cancel of [false, true]) test(`cleanup enrolls before acquisition and joins a late handle, cancellation=${cancel}`, async () => {
  const entered = deferred(), release = deferred();
  let releases = 0;
  const context = owner(fs => ({
    async create(...args) { assert.ok(context.cleanups.length); const entry = await fs.create!(...args); entered.resolve(); await release.promise; return entry; },
    async release(...args) { releases++; await fs.release(...args); },
  }));
  const opening = openFileOutput(context, "/out", { flag: "w" });
  const rejected = assert.rejects(opening, error => cancel ? error === false : error instanceof FsError && error.code === "EBADF");
  await entered.promise;
  if (cancel) context.controller.abort(false);
  let drained = false;
  const cleanup = context.drain().then(() => { drained = true; });
  await Promise.resolve();
  assert.equal(drained, false);
  release.resolve();
  await Promise.all([rejected, cleanup]);
  assert.equal(releases, 1);
});

for (const closing of ["finish", "cleanup", "release"] as const) test(`output ${closing} closes admission while draining admitted partial writes`, async () => {
  const entered = deferred(), release = deferred();
  let releases = 0, observations = 0, syncs = 0;
  const context = owner(fs => ({
    async write(ino, fh, offset, bytes, options) { entered.resolve(); await release.promise; return fs.write!(ino, fh, offset, bytes.subarray(0, 1), options); },
    async seekEnd(...args) { observations++; return fs.seekEnd!(...args); },
    async fsync(...args) { syncs++; await fs.fsync!(...args); },
    async release(...args) { releases++; await fs.release(...args); },
  }));
  const target = await openFileOutput(context, "/out", { flag: "w" });
  const seek = target.descriptor.seekEnd;
  const sync = target.descriptor.fsync;
  const writing = target.sink.write(Uint8Array.of(1, 2));
  await entered.promise;
  const retiring = closing === "finish" ? target.finish() : closing === "cleanup" ? Promise.resolve(context.cleanups[0]!()) : target.descriptor.release();
  const late = Promise.all([
    assert.rejects(seek(), { code: "EBADF" }),
    assert.rejects(sync(false), { code: "EBADF" }),
    assert.rejects(target.sink.write(Uint8Array.of(3)), { code: "EBADF" }),
  ]);
  void late.catch(() => {});
  assert.equal(releases, 0);
  release.resolve();
  try {
    await Promise.all([writing, retiring, late]);
    assert.equal(observations, 0);
    assert.equal(syncs, 0);
    assert.equal(releases, 1);
    assert.deepEqual(await readFuseFile(context.backing, "/out"), Uint8Array.of(1, 2));
    assert.equal(target.descriptor.release(), target.descriptor.release());
  } finally { await Promise.allSettled([writing, retiring, late]); await context.drain(); }
});

for (const reason of [undefined, false, 0, "", null]) test(`write failure ${String(reason)} wins over later release failure`, async () => {
  const context = owner(fs => ({ async write() { throw reason; }, async release(...args) { await fs.release(...args); throw new Error("secondary release"); } }));
  const target = await openFileOutput(context, "/out", { flag: "w" });
  await assert.rejects(target.sink.write(Uint8Array.of(1)), error => Object.is(error, reason));
  await assert.rejects(target.finish(), error => Object.is(error, reason));
  assert.ok((await context.drain()).every(result => result.status === "fulfilled" || Object.is(result.reason, reason)));
});

for (const reason of [false, NaN]) test(`release failure ${String(reason)} remains until explicitly acknowledged`, async () => {
  const context = owner(fs => ({ async release(...args) { await fs.release(...args); throw reason; } }));
  const target = await openFileOutput(context, "/out", { flag: "w" });
  await assert.rejects(target.finish(), error => Object.is(error, reason));
  assert.deepEqual(await context.drain(), [{ status: "rejected", reason }]);
  assert.equal(target.descriptor.acknowledgeReleaseFailure(reason), true);
  await assert.rejects(target.descriptor.release(), error => Object.is(error, reason));
  await assert.rejects(target.finish(), error => Object.is(error, reason));
  assert.deepEqual(await context.drain(), [{ status: "fulfilled", value: undefined }]);
});

for (const reason of [undefined, false, 0, "", null]) test(`explicit abort ${String(reason)} drains admitted work before release`, async () => {
  const entered = deferred(), release = deferred();
  let releases = 0;
  const context = owner(fs => ({ async write() { entered.resolve(); await release.promise; return 1; }, async release(...args) { releases++; await fs.release(...args); } }));
  const target = await openFileOutput(context, "/out", { flag: "w" });
  const rejected = assert.rejects(target.sink.write(Uint8Array.of(1)), error => Object.is(error, reason));
  await entered.promise;
  let aborted = false;
  const aborting = target.abort(reason).then(() => { aborted = true; });
  await Promise.resolve();
  assert.equal(aborted, false);
  assert.equal(releases, 0);
  release.resolve();
  await Promise.all([aborting, rejected]);
  assert.equal(releases, 1);
  await assert.rejects(target.finish(), error => Object.is(error, reason));
});

for (const reason of [false, 0, "", null]) test(`root cancellation ${String(reason)} wins over late writer and release errors`, async () => {
  const entered = deferred(), release = deferred();
  let released = false;
  const context = owner(fs => ({ async write() { entered.resolve(); await release.promise; throw new Error("late writer"); },
    async release(...args) { await fs.release(...args); released = true; throw new Error("late release"); } }));
  const target = await openFileOutput(context, "/out", { flag: "w" });
  const rejected = assert.rejects(target.sink.write(Uint8Array.of(1)), error => Object.is(error, reason));
  await entered.promise;
  context.controller.abort(reason);
  const finishing = assert.rejects(target.finish(), error => Object.is(error, reason));
  assert.equal(released, false);
  release.resolve();
  await Promise.all([rejected, finishing]);
  assert.equal(released, true);
  await context.drain();
});
