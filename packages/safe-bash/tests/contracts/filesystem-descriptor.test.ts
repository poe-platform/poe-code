import { readFuseDirectory, readFuseFile, readlinkFusePath, removeFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, FsError } from "@poe-code/safe-fs";
import type { InvocationCleanup } from "../../src/contracts/command.js";
import { bindFileOutputBudget, writeFileOutputCounted, type CountedFileWrite } from "../../src/contracts/filesystem-output.js";
import { openCommandFile } from "../../src/contracts/filesystem-descriptor.js";
import { addAbortSignalWaiter, createManagedControlController } from "../../src/fs/creation-mask.js";

test("descriptor retirement preserves another managed cancellation waiter", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input", Uint8Array.of(1));
  const controller = createManagedControlController();
  const observed: unknown[] = [];
  addAbortSignalWaiter(controller.signal, reason => observed.push(reason));
  const descriptor = await openCommandFile({ fs: fs, signal: controller.signal }, "/input", { access: "read", flag: "r" });
  await descriptor.release();
  controller.abort(false);
  assert.deepEqual(observed, [false]);
});

function deferred<Value = void>() {
  let resolve!: (value: Value) => void;
  const promise = new Promise<Value>(done => { resolve = done; });
  return { promise, resolve };
}

function owner() {
  const memory = createMemoryFuseFileSystem();
  const fs = { ...memory };
  const cleanups: InvocationCleanup[] = [];
  const controller = new AbortController();
  return { memory, fs, signal: controller.signal, controller, cleanups,
    registerCleanup: (cleanup: InvocationCleanup) => { cleanups.push(cleanup); } };
}

function ledger(limit: number) {
  let used = 0;
  const counted: CountedFileWrite = async (chunk, write) => {
    if (chunk.byteLength > limit - used) throw new Error("test output limit");
    used += chunk.byteLength;
    const count = await write();
    assert.ok(Number.isSafeInteger(count) && count >= 0 && count <= chunk.byteLength);
    used -= chunk.byteLength - count;
    return count;
  };
  return { counted, used: () => used };
}

test("standalone counted writes preserve validated successful partial counts", async () => {
  const context = { signal: new AbortController().signal };
  assert.equal(await writeFileOutputCounted(context, Uint8Array.of(1, 2, 3), async () => 2), 2);
  assert.equal(await writeFileOutputCounted(context, new Uint8Array(), async () => 0), 0);
});

test("sink enrollment without counted enrollment refuses before invoking a writer", async () => {
  const context = owner();
  bindFileOutputBudget(context, sink => sink);
  let calls = 0;
  await assert.rejects(writeFileOutputCounted(context, Uint8Array.of(1), async () => { calls++; return 1; }), { code: "ENOTSUP" });
  assert.equal(calls, 0);
});

test("counted bindings follow cleanup ownership across copied contexts and isolate other owners", async () => {
  const context = owner();
  const budget = ledger(4);
  bindFileOutputBudget(context, sink => sink, budget.counted);
  assert.equal(await writeFileOutputCounted({ ...context }, new Uint8Array(4), async () => 2), 2);
  assert.equal(budget.used(), 2);
  assert.equal(await writeFileOutputCounted(context, new Uint8Array(2), async () => 2), 2);
  await assert.rejects(writeFileOutputCounted(context, new Uint8Array(1), async () => 1), /test output limit/);
  assert.equal(await writeFileOutputCounted(owner(), new Uint8Array(5), async () => 5), 5);
});

for (const count of [-1, 1.5, NaN, Infinity, 4]) {
  test(`invalid successful count ${count} retains the full reservation`, async () => {
    const context = owner();
    const budget = ledger(3);
    bindFileOutputBudget(context, sink => sink, budget.counted);
    await assert.rejects(writeFileOutputCounted(context, new Uint8Array(3), async () => count), { code: "EIO" });
    assert.equal(budget.used(), 3);
  });
}

for (const reason of [undefined, null, false, 0, ""]) {
  test(`writer failure ${String(reason)} preserves identity and conservative charge`, async () => {
    const context = owner();
    const budget = ledger(3);
    bindFileOutputBudget(context, sink => sink, budget.counted);
    await assert.rejects(writeFileOutputCounted(context, new Uint8Array(3), async () => { throw reason; }), error => error === reason);
    assert.equal(budget.used(), 3);
  });
}

test("root cancellation during a successful partial write prevents a refund", async () => {
  const context = owner();
  const budget = ledger(3);
  bindFileOutputBudget(context, sink => sink, budget.counted);
  await assert.rejects(writeFileOutputCounted(context, new Uint8Array(3), async () => {
    context.controller.abort(false);
    return 1;
  }), error => error === false);
  assert.equal(budget.used(), 3);
});


test("native acquisition registers cleanup before creation and retains an unlinked inode", async () => {
  const context = owner(), create = context.fs.create!;
  context.fs.create = async (...args) => { assert.equal(context.cleanups.length, 1); return create(...args); };
  const descriptor = await openCommandFile(context, "/file", { access: "readwrite", flag: "wx" });
  await descriptor.write(0n, Uint8Array.of(1, 2, 3));
  await removeFusePath(context.memory, "/file");
  await writeFuseFile(context.memory, "/file", Uint8Array.of(9));
  await descriptor.write(0n, Uint8Array.of(4));
  assert.deepEqual(await descriptor.read(0n, 3), Uint8Array.of(4, 2, 3));
  assert.deepEqual(await readFuseFile(context.memory, "/file"), Uint8Array.of(9));
  const releasing = descriptor.release();
  assert.equal(descriptor.release(), releasing);
  await releasing;
  await context.cleanups[0]!();
  await assert.rejects(descriptor.getattr(), { code: "EBADF" });
});

test("missing counted enrollment refuses before truncation", async () => {
  const context = owner();
  await writeFuseFile(context.memory, "/file", Uint8Array.of(7));
  bindFileOutputBudget(context, sink => sink);
  await assert.rejects(openCommandFile(context, "/file", { access: "write", flag: "w" }), { code: "ENOTSUP" });
  assert.deepEqual(await readFuseFile(context.memory, "/file"), Uint8Array.of(7));
});

test("native partial writes retain their counts and share counted admission", async () => {
  const context = owner(), budget = ledger(3), write = context.fs.write!;
  bindFileOutputBudget(context, sink => sink, budget.counted);
  context.fs.write = (ino, fh, offset, bytes, options) => write(ino, fh, offset, bytes.subarray(0, 1), options);
  const descriptor = await openCommandFile(context, "/file", { access: "write", flag: "wx" });
  for (let left = 3; left > 0; left--) assert.equal(await descriptor.write(BigInt(3 - left), new Uint8Array(left).fill(left)), 1);
  assert.equal(budget.used(), 3);
  await assert.rejects(descriptor.write(3n, Uint8Array.of(4)), /test output limit/);
  await descriptor.release();
  assert.deepEqual(await readFuseFile(context.memory, "/file"), Uint8Array.of(3, 2, 1));
});

test("late acquisition drains native release before root cancellation settles", async () => {
  const context = owner(), create = context.fs.create!, release = context.fs.release;
  const entered = deferred(), delivered = deferred(), retiring = deferred(), retired = deferred();
  let releases = 0, settled = false;
  context.fs.create = async (...args) => { const entry = await create(...args); entered.resolve(); await delivered.promise; return entry; };
  context.fs.release = async (...args) => { releases++; retiring.resolve(); await retired.promise; await release(...args); throw 0; };
  const opening = openCommandFile(context, "/file", { access: "write", flag: "wx" });
  const checked = assert.rejects(opening, error => error === false);
  void checked.then(() => { settled = true; });
  await entered.promise;
  context.controller.abort(false);
  delivered.resolve();
  await retiring.promise;
  assert.equal(settled, false);
  retired.resolve();
  await checked;
  assert.equal(releases, 1);
});

test("release seals admission and drains borrowed writes", async () => {
  const context = owner(), write = context.fs.write!, release = context.fs.release;
  const entered = deferred(), complete = deferred();
  let releases = 0;
  const bytes = Uint8Array.of(255, 0, 128);
  context.fs.write = async (...args) => { entered.resolve(); await complete.promise; assert.equal(args[3], bytes); return write(...args); };
  context.fs.release = async (...args) => { releases++; await release(...args); };
  const descriptor = await openCommandFile(context, "/file", { access: "write", flag: "wx" });
  const writing = descriptor.write(0n, bytes);
  await entered.promise;
  const closing = descriptor.release();
  await assert.rejects(descriptor.write(3n, bytes), { code: "EBADF" });
  assert.equal(releases, 0);
  complete.resolve();
  assert.equal(await writing, 3);
  await closing;
  assert.equal(releases, 1);
});

test("missing native creation refuses without path emulation", async () => {
  const context = owner();
  delete context.fs.create;
  await assert.rejects(openCommandFile(context, "/file", { access: "write", flag: "wx" }), error => error instanceof FsError && error.code === "ENOTSUP");
  assert.deepEqual(await readFuseDirectory(context.memory, "/"), []);
});

for (const origin of ["root", "open", "operation"] as const) test(`native metadata drains ${origin} cancellation`, async () => {
  const context = owner(), local = new AbortController(), entered = deferred(), complete = deferred();
  const release = context.fs.release;
  let released = false;
  context.fs.release = async (...args) => { released = true; await release(...args); };
  const descriptor = await openCommandFile(context, "/file", { access: "write", flag: "wx", ...(origin === "open" ? { signal: local.signal } : {}) });
  context.fs.fileInfo = async (_ino, _fh, options) => {
    entered.resolve(); await complete.promise;
    assert.equal(options?.signal?.aborted, true);
    assert.equal(options?.signal?.reason, false);
    return { seekable: true };
  };
  const query = descriptor.fileInfo(origin === "operation" ? { signal: local.signal } : {});
  const checked = assert.rejects(query, reason => reason === false);
  await entered.promise;
  (origin === "root" ? context.controller : local).abort(false);
  const closing = descriptor.release();
  assert.equal(released, false);
  complete.resolve();
  await checked;
  await closing;
  assert.equal(released, true);
});

test("exclusive creation refuses a looping final symlink without following it", async () => {
  const context = owner();
  await symlinkFusePath(context.memory, "self", "/self");
  await assert.rejects(openCommandFile(context, "/self", { access: "write", flag: "wx" }), { code: "EEXIST" });
  assert.equal(await readlinkFusePath(context.memory, "/self"), "self");
});
