import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, FsError } from "@poe-code/safe-fs";
import type { InvocationCleanup } from "../../src/contracts/command.js";
import { openCommandFile } from "../../src/contracts/filesystem-descriptor.js";
import { bindFileOutputBudget, openFileOutput } from "../../src/contracts/filesystem-output.js";
import { Budget, defaultLimits } from "../../src/shell/runtime.js";
function latch() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}
function fixture(options: { limit?: number; write?: (bytes: Uint8Array, offset: bigint) => Promise<number> } = {}) {
  const native = createMemoryFuseFileSystem(), controller = new AbortController();
  const budget = new Budget({ ...defaultLimits, maxOutputBytes: options.limit ?? 0 }, controller.signal);
  const cleanups: InvocationCleanup[] = [], resource = { calls: 0, closes: 0 };
  const fs = { ...native,
    async write(...args: Parameters<NonNullable<typeof native.write>>) {
      resource.calls++; return options.write ? options.write(args[3], args[2]) : native.write!(...args);
    },
    async release(...args: Parameters<typeof native.release>) { resource.closes++; await native.release(...args); },
  };
  const context = { fs, signal: budget.signal, registerCleanup: (cleanup: InvocationCleanup) => { cleanups.push(cleanup); } };
  bindFileOutputBudget(context, sink => budget.sink(sink), (bytes, write) => budget.writeCounted(bytes, write));
  return { context, budget, controller, resource, async drain() {
    try { await Promise.allSettled(cleanups.map(cleanup => cleanup())); } finally { budget.close(); }
  } };
}
for (const route of ["command", "output"] as const) {
  test(`independent ${route} explicit empty descriptor write preserves EPERM through real zero budget`, async context => {
    const failure = new FsError("EPERM", { syscall: "write" });
    const host = fixture({ async write() { throw failure; } });
    context.after(host.drain);
    const descriptor = route === "command"
      ? await openCommandFile(host.context, "/node", { access: "write", flag: "wx" })
      : (await openFileOutput(host.context, "/node", { flag: "w" })).descriptor!;
    await assert.rejects(descriptor.write(0n, new Uint8Array()), error => error === failure);
    assert.equal(host.resource.calls, 1);
    assert.equal(host.budget.bytes, 0);
    await descriptor.release();
    assert.equal(host.resource.closes, 1);
  });
}

test("readonly native descriptors reject empty writes before backend and budget admission", async context => {
  const host = fixture(); context.after(host.drain);
  const descriptor = await openCommandFile(host.context, "/node", { access: "read", flag: "wx" });
  await assert.rejects(descriptor.write(0n, new Uint8Array()), { code: "EBADF" });
  assert.equal(host.resource.calls, 0); assert.equal(host.budget.bytes, 0);
});
for (const reason of [false, 0, null]) test(`independent deferred empty write drains before close with root cancellation ${reason}`, async context => {
  const started = latch();
  const complete = latch();
  const host = fixture({ async write() { started.resolve(); await complete.promise; throw new FsError("EPERM"); } });
  context.after(host.drain);
  const descriptor = await openCommandFile(host.context, "/node", { access: "write", flag: "wx" });
  const writing = descriptor.write(0n, new Uint8Array());
  const rejected = assert.rejects(writing, error => Object.is(error, reason));
  await started.promise;
  host.controller.abort(reason);
  const closing = descriptor.release();
  assert.equal(host.resource.closes, 0);
  complete.resolve();
  await rejected;
  await closing;
  assert.equal(host.resource.calls, 1);
  assert.equal(host.resource.closes, 1);
  assert.equal(host.budget.bytes, 0);
});

test("independent partial refund and later empty failure share the stdout ledger without double charging", async context => {
  const failure = new FsError("EPERM");
  const host = fixture({ limit: 3, async write(bytes) {
    if (bytes.length === 0) throw failure;
    return 1;
  } });
  context.after(host.drain);
  const stdout = host.budget.sink({ async write() {} });
  await stdout.write(Uint8Array.of(9));
  const descriptor = await openCommandFile(host.context, "/node", { access: "write", flag: "wx" });
  assert.equal(await descriptor.write(0n, Uint8Array.of(1, 2)), 1);
  assert.equal(host.budget.bytes, 2);
  await assert.rejects(descriptor.write(0n, new Uint8Array()), error => error === failure);
  assert.equal(host.budget.bytes, 2);
  assert.equal(await descriptor.write(1n, Uint8Array.of(3)), 1);
  assert.equal(host.budget.bytes, 3);
  assert.equal(host.resource.calls, 3);
});

test("independent invalid positive count for an empty write is EIO with zero charge", async context => {
  const host = fixture({ async write() { return 1; } });
  context.after(host.drain);
  const descriptor = await openCommandFile(host.context, "/node", { access: "write", flag: "wx" });
  await assert.rejects(descriptor.write(0n, new Uint8Array()), { code: "EIO" });
  assert.equal(host.resource.calls, 1);
  assert.equal(host.budget.bytes, 0);
});
