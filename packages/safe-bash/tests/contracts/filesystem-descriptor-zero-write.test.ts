import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, FsError, type FsOptions } from "@poe-code/safe-fs";
import type { InvocationCleanup } from "../../src/contracts/command.js";
import { openCommandFile } from "../../src/contracts/filesystem-descriptor.js";
import { bindFileOutputBudget, openFileOutput } from "../../src/contracts/filesystem-output.js";
function deferred<Value = void>() {
  let resolve!: (value: Value) => void;
  const promise = new Promise<Value>(done => { resolve = done; });
  return { promise, resolve };
}
async function fixture(options: {
  limit?: number;
  write?: (bytes: Uint8Array, offset: bigint, options: FsOptions) => Promise<number>;
  close?: () => Promise<void>;
} = {}) {
  const memory = createMemoryFuseFileSystem();
  await writeFuseFile(memory, "/retained", Uint8Array.of(10, 20, 30));
  const native = memory, controller = new AbortController(), cleanups: InvocationCleanup[] = [];
  const resource = { closes: 0, charged: 0, reservations: [] as number[],
    retainedCalls: [] as { buffer: Uint8Array; position: bigint }[], backendCalls: 0 };
  const fs = { ...native,
    async write(ino: Parameters<NonNullable<typeof native.write>>[0], fh: Parameters<NonNullable<typeof native.write>>[1], offset: bigint, bytes: Uint8Array, supplied: FsOptions = {}) {
      await native.write!(ino, fh, offset, new Uint8Array(), supplied);
      resource.retainedCalls.push({ buffer: bytes, position: offset }); resource.backendCalls++;
      return options.write ? options.write(bytes, offset, supplied) : native.write!(ino, fh, offset, bytes, supplied);
    },
    async release(...args: Parameters<typeof native.release>) { resource.closes++; await native.release(...args); await options.close?.(); },
  };
  const context = { fs, signal: controller.signal, registerCleanup: (cleanup: InvocationCleanup) => { cleanups.push(cleanup); } };
  bindFileOutputBudget(context, sink => sink, async (bytes, write) => {
    if (bytes.length > (options.limit ?? 4) - resource.charged) throw new Error("fixture quota");
    resource.reservations.push(bytes.length); resource.charged += bytes.length;
    const count = await write(); resource.charged -= bytes.length - count; return count;
  });
  return { context, memory, controller, cleanups, resource };
}
const routes = [
  { name: "command", async open(host: Awaited<ReturnType<typeof fixture>>) {
    const descriptor = await openCommandFile(host.context, "/retained", { access: "write", flag: "r" });
    return { descriptor, finish: descriptor.release };
  } },
  { name: "output descriptor", async open(host: Awaited<ReturnType<typeof fixture>>) {
    const output = await openFileOutput(host.context, "/retained", { flag: "w" });
    return { descriptor: output.descriptor!, finish: () => output.finish() };
  } },
];

for (const route of routes) {
  test(`${route.name} forwards each explicit empty write once at zero remaining quota`, async context => {
    const host = await fixture({ limit: 0 });
    const opened = await route.open(host);
    context.after(() => opened.finish());
    const empty = new Uint8Array();
    assert.equal(await opened.descriptor.write(0n, empty), 0);
    assert.equal(await opened.descriptor.write(9n, empty), 0);
    assert.equal(host.resource.retainedCalls[0]!.buffer, empty);
    assert.equal(host.resource.retainedCalls[1]!.buffer, empty);
    assert.deepEqual(host.resource.retainedCalls.map(call => call.position), [0n, 9n]);
    assert.equal(host.resource.backendCalls, 2);
    assert.deepEqual(host.resource.reservations, [0, 0]);
    assert.equal(host.resource.charged, 0);
    assert.deepEqual(await readFuseFile(host.memory, "/retained"), route.name === "command" ? Uint8Array.of(10, 20, 30) : new Uint8Array());
    await assert.rejects(opened.descriptor.write(0n, Uint8Array.of(1)), { message: "fixture quota" });
    assert.equal(host.resource.backendCalls, 2);
  });

  for (const position of [-1n, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) test(`${route.name} validates empty-write offset ${position} before backend delegation`, async context => {
    const host = await fixture();
    const opened = await route.open(host);
    context.after(() => opened.finish());
    await assert.rejects(opened.descriptor.write(position as bigint, new Uint8Array()), { code: "EINVAL" });
    assert.equal(host.resource.backendCalls, 0);
    assert.deepEqual(host.resource.reservations, [0]);
    assert.equal(host.resource.charged, 0);
  });

  for (const count of [-1, 1, 0.5, NaN, Infinity]) test(`${route.name} rejects invalid zero-write count ${count} without negative quota`, async context => {
    const host = await fixture({ write: async () => count });
    const opened = await route.open(host);
    context.after(() => opened.finish());
    await assert.rejects(opened.descriptor.write(0n, new Uint8Array()), { code: "EIO" });
    assert.equal(host.resource.backendCalls, 1);
    assert.deepEqual(host.resource.reservations, [0]);
    assert.equal(host.resource.charged, 0);
    assert.deepEqual(await readFuseFile(host.memory, "/retained"), route.name === "command" ? Uint8Array.of(10, 20, 30) : new Uint8Array());
  });

  for (const reason of [undefined, null, false, 0, "", new FsError("ENOSPC"), new FsError("EIO"), new FsError("EPIPE")]) test(`${route.name} retains empty-write backend failure ${String(reason)} without masking or byte charges`, async context => {
    let fail = true;
    const host = await fixture({ write: async () => { if (fail) throw reason; return 0; } });
    const opened = await route.open(host);
    context.after(() => opened.finish());
    await assert.rejects(opened.descriptor.write(0n, new Uint8Array()), error => Object.is(error, reason));
    assert.equal(host.resource.backendCalls, 1);
    assert.equal(host.resource.charged, 0);
    fail = false;
    assert.equal(await opened.descriptor.write(0n, new Uint8Array()), 0);
    assert.equal(host.resource.backendCalls, 2);
    assert.deepEqual(host.resource.reservations, [0, 0]);
  });

  for (const reason of [null, false, 0, ""]) test(`${route.name} preadmission cancellation ${String(reason)} prevents empty delegation and reservation`, async context => {
    const host = await fixture();
    const opened = await route.open(host);
    context.after(() => opened.finish());
    const local = new AbortController();
    local.abort(reason);
    let gets = 0;
    await assert.rejects(opened.descriptor.write(0n, new Uint8Array(), { get signal() { gets++; return local.signal; } }), error => Object.is(error, reason));
    assert.equal(gets, 1);
    assert.equal(host.resource.backendCalls, 0);
    assert.deepEqual(host.resource.reservations, []);
    assert.equal(await opened.descriptor.write(0n, new Uint8Array()), 0);
    assert.equal(host.resource.backendCalls, 1);
  });

  for (const reason of [null, false, 0, ""]) test(`${route.name} queued cancellation ${String(reason)} cannot spill into another zero write`, { timeout: 2000 }, async context => {
    const entered = deferred();
    const release = deferred();
    const host = await fixture({ write: async () => { entered.resolve(); await release.promise; return 0; } });
    const opened = await route.open(host);
    context.after(async () => { release.resolve(); await opened.finish(); });
    const first = opened.descriptor.write(0n, new Uint8Array());
    await entered.promise;
    const local = new AbortController();
    const rejected = assert.rejects(opened.descriptor.write(0n, new Uint8Array(), { signal: local.signal }), error => Object.is(error, reason));
    const peer = opened.descriptor.write(0n, new Uint8Array());
    local.abort(reason);
    release.resolve();
    assert.equal(await first, 0);
    await rejected;
    assert.equal(await peer, 0);
    assert.equal(host.resource.backendCalls, 2);
    assert.deepEqual(host.resource.reservations, [0, 0]);
    assert.equal(host.controller.signal.aborted, false);
  });

  for (const reason of [null, false, 0, ""]) test(`${route.name} root cancellation ${String(reason)} joins admitted empty backend work`, { timeout: 2000 }, async context => {
    const entered = deferred();
    const release = deferred();
    const host = await fixture({ write: async (_buffer, _position, supplied) => {
      entered.resolve();
      await release.promise;
      supplied.signal?.throwIfAborted();
      return 0;
    } });
    const opened = await route.open(host);
    context.after(async () => { release.resolve(); await Promise.allSettled([opened.finish(), ...host.cleanups.map(cleanup => cleanup())]); });
    const rejected = assert.rejects(opened.descriptor.write(0n, new Uint8Array()), error => Object.is(error, reason));
    await entered.promise;
    host.controller.abort(reason);
    assert.equal(host.resource.closes, 0);
    release.resolve();
    await rejected;
    await Promise.allSettled([opened.finish(), ...host.cleanups.map(cleanup => cleanup())]);
    assert.equal(host.resource.closes, 1);
    assert.equal(host.resource.backendCalls, 1);
    assert.equal(host.resource.charged, 0);
    await assert.rejects(opened.descriptor.write(0n, new Uint8Array()), error => Object.is(error, reason));
    assert.equal(host.resource.backendCalls, 1);
  });

  test(`${route.name} close seals admission but drains an already admitted zero write`, { timeout: 2000 }, async context => {
    const entered = deferred();
    const release = deferred();
    const host = await fixture({ write: async () => { entered.resolve(); await release.promise; return 0; } });
    const opened = await route.open(host);
    context.after(async () => { release.resolve(); await opened.finish(); });
    const writing = opened.descriptor.write(0n, new Uint8Array());
    await entered.promise;
    const closing = opened.finish();
    await assert.rejects(opened.descriptor.write(0n, new Uint8Array()), { code: "EBADF" });
    assert.equal(host.resource.closes, 0);
    release.resolve();
    assert.equal(await writing, 0);
    await closing;
    assert.equal(host.resource.closes, 1);
    assert.equal(host.resource.backendCalls, 1);
    assert.deepEqual(host.resource.reservations, [0]);
  });

  for (const reason of [undefined, null, false, 0, ""]) test(`${route.name} empty-write success does not hide close failure ${String(reason)}`, async () => {
    const host = await fixture({ close: async () => { throw reason; } });
    const opened = await route.open(host);
    try {
      assert.equal(await opened.descriptor.write(0n, new Uint8Array()), 0);
      await assert.rejects(opened.finish(), error => Object.is(error, reason));
      assert.deepEqual(await Promise.allSettled(host.cleanups.map(cleanup => cleanup())), [{ status: "rejected", reason }]);
      assert.equal(opened.descriptor.acknowledgeReleaseFailure(reason), true);
      await Promise.all(host.cleanups.map(cleanup => cleanup()));
      assert.equal(host.resource.backendCalls, 1);
      assert.equal(host.resource.closes, 1);
      assert.equal(host.resource.charged, 0);
    } finally {
      await Promise.allSettled([opened.finish(), ...host.cleanups.map(cleanup => cleanup())]);
    }
  });
}
