import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, FsError, type FuseAppendResult } from "@poe-code/safe-fs";
import { openCommandFile } from "../../src/contracts/filesystem-descriptor.js";
import { bindFileOutputBudget } from "../../src/contracts/filesystem-output.js";
import type { InvocationCleanup } from "../../src/contracts/command.js";
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}
for (const appendPosition of [true, false, undefined]) test(`native append metadata retains optional boolean ${appendPosition}`, async t => {
  const memory = createMemoryFuseFileSystem(), fs = { ...memory };
  fs.fileInfo = async () => ({ seekable: appendPosition === true, ...(appendPosition === undefined ? {} : { appendPosition }) });
  fs.append = async () => ({ count: 1 });
  const descriptor = await openCommandFile({ fs, signal: new AbortController().signal }, "/file", { access: "write", flag: "wx" });
  t.after(() => descriptor.release());
  assert.deepEqual(await descriptor.fileInfo(), { seekable: appendPosition === true, ...(appendPosition === undefined ? {} : { appendPosition }) });
  assert.deepEqual(await descriptor.append(Uint8Array.of(1)), { count: 1 });
});
test("concurrent native append returns each writer's own receipt despite delayed replies", async t => {
  const memory = createMemoryFuseFileSystem(); await writeFuseFile(memory, "/file", Uint8Array.of(0));
  const fs = { ...memory }, append = fs.append!, firstCommitted = deferred(), reply = deferred();
  let calls = 0, metadata = 0;
  fs.append = async (...args) => {
    const receipt = await append(...args);
    if (++calls === 1) { firstCommitted.resolve(); await reply.promise; }
    return receipt;
  };
  const context = { fs, signal: new AbortController().signal };
  const first = await openCommandFile(context, "/file", { access: "write", flag: "a" });
  const second = await openCommandFile(context, "/file", { access: "write", flag: "a" });
  t.after(async () => { reply.resolve(); await Promise.all([first.release(), second.release()]); });
  fs.getattr = async () => { metadata++; throw new Error("append must not synthesize position from metadata"); };
  const writing = first.append(Uint8Array.of(1, 2));
  await firstCommitted.promise;
  assert.deepEqual(await second.append(Uint8Array.of(3)), { count: 1, position: 4n });
  reply.resolve();
  assert.deepEqual(await writing, { count: 2, position: 3n });
  assert.equal(metadata, 0);
  assert.deepEqual(await readFuseFile(memory, "/file"), Uint8Array.of(0, 1, 2, 3));
});
test("append retains exact bigint positions beyond safe-number range", async t => {
  const fs = { ...createMemoryFuseFileSystem() }, position = 2n ** 60n + 7n;
  fs.append = async () => ({ count: 1, position });
  const descriptor = await openCommandFile({ fs, signal: new AbortController().signal }, "/file", { access: "write", flag: "wx" });
  t.after(() => descriptor.release());
  assert.deepEqual(await descriptor.append(Uint8Array.of(1)), { count: 1, position });
});
test("missing native append refuses without seek/getattr/write fallback", async t => {
  const fs = { ...createMemoryFuseFileSystem() };
  const descriptor = await openCommandFile({ fs, signal: new AbortController().signal }, "/file", { access: "write", flag: "wx" });
  t.after(() => descriptor.release());
  delete fs.append;
  fs.getattr = fs.write = fs.seekEnd = async () => { throw new Error("forbidden append fallback"); };
  await assert.rejects(descriptor.append(Uint8Array.of(1)), { code: "ENOTSUP" });
});
for (const operation of ["write", "append"] as const) test(`readonly native descriptor rejects ${operation} before budget/backend admission`, async t => {
  const fs = { ...createMemoryFuseFileSystem() }, cleanups: InvocationCleanup[] = [];
  let calls = 0, charges = 0;
  fs.write = async () => { calls++; return 1; };
  fs.append = async () => { calls++; return { count: 1 }; };
  const context = { fs, signal: new AbortController().signal, registerCleanup(cleanup: InvocationCleanup) { cleanups.push(cleanup); } };
  bindFileOutputBudget(context, sink => sink, async (_bytes, write) => { charges++; return write(); });
  const descriptor = await openCommandFile(context, "/file", { access: "read", flag: "wx" });
  t.after(() => descriptor.release());
  await assert.rejects(operation === "write" ? descriptor.write(0n, Uint8Array.of(1)) : descriptor.append(Uint8Array.of(1)), { code: "EBADF" });
  assert.equal(calls, 0); assert.equal(charges, 0);
});
for (const reason of [undefined, null, false, 0, "", new FsError("ENOSPC")]) test(`native append preserves failure ${String(reason)} and its reservation`, async t => {
  const fs = { ...createMemoryFuseFileSystem() }, cleanups: InvocationCleanup[] = [];
  let charged = 0;
  fs.append = async () => { throw reason; };
  const context = { fs, signal: new AbortController().signal, registerCleanup(cleanup: InvocationCleanup) { cleanups.push(cleanup); } };
  bindFileOutputBudget(context, sink => sink, async (bytes, write) => { charged += bytes.length; return write(); });
  const descriptor = await openCommandFile(context, "/file", { access: "write", flag: "wx" });
  t.after(() => descriptor.release());
  await assert.rejects(descriptor.append(Uint8Array.of(1, 2)), error => Object.is(error, reason));
  assert.equal(charged, 2);
});
test("provider-reentrant release drains append and skips queued cancellation", async () => {
  const fs = { ...createMemoryFuseFileSystem() }, entered = deferred(), complete = deferred(), local = new AbortController();
  let closing: Promise<void> | undefined, calls = 0, releases = 0;
  const release = fs.release;
  fs.release = async (...args) => { releases++; await release(...args); };
  const descriptor = await openCommandFile({ fs, signal: new AbortController().signal }, "/file", { access: "write", flag: "wx" });
  fs.append = async () => {
    calls++; entered.resolve(); await complete.promise;
    closing = descriptor.release();
    return { count: 1, position: 1n } satisfies FuseAppendResult;
  };
  const first = descriptor.append(Uint8Array.of(1)); await entered.promise;
  const queued = descriptor.append(Uint8Array.of(2), { signal: local.signal });
  const checked = assert.rejects(queued, error => error === false);
  local.abort(false); complete.resolve();
  assert.deepEqual(await first, { count: 1, position: 1n });
  await checked; await closing;
  assert.equal(calls, 1); assert.equal(releases, 1);
});
