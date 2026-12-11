import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, type FuseFileSystem, type FsOptions } from "@poe-code/safe-fs";
import type { InvocationCleanup } from "../../src/contracts/command.js";
import { bindFileOutputBudget, openFileOutput, type FileOutput } from "../../src/contracts/filesystem-output.js";

function deferred<Value = void>() {
  let resolve!: (value: Value) => void;
  const promise = new Promise<Value>(done => { resolve = done; });
  return { promise, resolve };
}

function fixture(options: {
  absent?: boolean;
  probe?: (options: FsOptions) => Promise<"ready" | "blocked" | "unknown">;
  close?: () => Promise<void>;
  decorate?: (fs: Partial<FuseFileSystem>) => void;
} = {}) {
  const backing = createMemoryFuseFileSystem();
  const controller = new AbortController();
  const cleanups: InvocationCleanup[] = [];
  const events: string[] = [];
  const resource = { bytes: [] as number[], closes: 0, probes: 0, charged: 0 };
  const hooks: Partial<FuseFileSystem> = {
    async create(...args) {
      assert.equal(cleanups.length, 1);
      assert.equal(args[2].access, "write");
      return backing.create!(...args);
    },
    async write(ino, fh, offset, bytes, supplied) {
      events.push("write");
      resource.bytes.push(...bytes);
      return backing.write!(ino, fh, offset, bytes, supplied);
    },
    async release(...args) { resource.closes++; events.push("close"); await backing.release(...args); await options.close?.(); },
  };
  const fs: FuseFileSystem = new Proxy(backing, { get(target, key) {
    if (Object.hasOwn(hooks, key)) return Reflect.get(hooks, key);
    const value: unknown = Reflect.get(target, key, target);
    return typeof value === "function" ? value.bind(target) : value;
  } });
  Object.defineProperty(hooks, "probeRead", { configurable: true, value: options.absent ? undefined : async function(this: FuseFileSystem, _ino: unknown, _fh: unknown, supplied: FsOptions = {}) {
    assert.equal(this, fs);
    resource.probes++;
    events.push("probe");
    return options.probe ? options.probe(supplied) : "ready";
  } });
  options.decorate?.(hooks);
  const context = { fs, signal: controller.signal, registerCleanup: (cleanup: InvocationCleanup) => { cleanups.push(cleanup); } };
  bindFileOutputBudget(context, sink => sink, async (chunk, write) => { resource.charged += chunk.length; return write(); });
  return { context, controller, cleanups, resource, events };
}

for (const readiness of ["ready", "blocked", "unknown"] as const) test(`output retained write-only descriptor propagates ${readiness} without charging or consuming`, async context => {
  const host = fixture({ probe: async () => readiness });
  const output = await openFileOutput(host.context, "/out", { flag: "w" });
  context.after(() => output.finish());
  assert.equal(typeof output.descriptor!.probeRead, "function");
  assert.equal(typeof output.descriptor!.probeRead, "function");
  assert.equal(await output.descriptor!.probeRead!(), readiness);
  assert.equal(await output.descriptor!.seekEnd(), 0n);
  assert.equal(host.resource.charged, 0);
  assert.deepEqual(host.resource.bytes, []);
  assert.deepEqual(host.events, ["probe"]);
  await assert.rejects(output.descriptor!.read(0n, 1), { code: "EBADF" });
  await output.sink.write(Uint8Array.of(0, 255, 3));
  assert.equal(await output.descriptor!.probeRead!(), readiness);
  assert.equal(host.resource.charged, 3);
  assert.deepEqual(host.resource.bytes, [0, 255, 3]);
});

test("output propagates the once-captured canonical receiver rather than reacquiring a method", async context => {
  let gets = 0;
  let retained!: Partial<FuseFileSystem>;
  const host = fixture({ decorate(descriptor) {
    retained = descriptor;
    const original = descriptor.probeRead!;
    Object.defineProperty(descriptor, "probeRead", { configurable: true, get() {
      gets++;
      return function(this: FuseFileSystem, ...args: Parameters<NonNullable<FuseFileSystem["probeRead"]>>) {
        assert.equal(this, host.context.fs);
        return original.call(this, ...args);
      };
    } });
  } });
  const output = await openFileOutput(host.context, "/out", { flag: "w" });
  context.after(() => output.finish());
  assert.equal(gets, 1);
  Object.defineProperty(retained, "probeRead", { get() { throw new Error("captured method only"); } });
  assert.equal(await output.descriptor!.probeRead!(), "ready");
  assert.equal(gets, 1);
});

test("output leaves absent native observation unadvertised", async context => {
  const host = fixture({ absent: true });
  const output = await openFileOutput(host.context, "/out", { flag: "w" });
  context.after(() => output.finish());
  assert.equal(output.descriptor.probeRead, undefined);
  assert.equal(host.resource.probes, 0);
});

for (const reason of [undefined, null, false, 0, ""]) test(`output preserves advertised getter failure and drains acquisition ${String(reason)}`, async () => {
  const host = fixture({ decorate(descriptor) {
    Object.defineProperty(descriptor, "probeRead", { get() { throw reason; } });
  } });
  try {
    await assert.rejects(openFileOutput(host.context, "/out", { flag: "w" }), error => Object.is(error, reason));
  } finally {
    await Promise.allSettled(host.cleanups.map(cleanup => cleanup()));
  }
  assert.equal(host.resource.closes, 1);
  assert.equal(host.resource.charged, 0);
});

for (const invalid of [undefined, false, "READY", {}]) test(`output rejects invalid raw observation ${JSON.stringify(invalid)}`, async context => {
  const host = fixture({ decorate(descriptor) { Object.defineProperty(descriptor, "probeRead", { value: async () => invalid }); } });
  const output = await openFileOutput(host.context, "/out", { flag: "w" });
  context.after(() => output.finish());
  assert.equal(typeof output.descriptor!.probeRead, "function");
  await assert.rejects(output.descriptor!.probeRead!(), { code: "EIO", syscall: "probeRead" });
  assert.equal(host.resource.charged, 0);
});

for (const reason of [undefined, null, false, 0, ""]) test(`output preserves exact query failure without retiring the sink ${String(reason)}`, async context => {
  const host = fixture({ probe: async () => { throw reason; } });
  const output = await openFileOutput(host.context, "/out", { flag: "w" });
  context.after(() => output.finish());
  assert.equal(typeof output.descriptor!.probeRead, "function");
  await assert.rejects(output.descriptor!.probeRead!(), error => Object.is(error, reason));
  await output.sink.write(Uint8Array.of(6));
  assert.deepEqual(host.resource.bytes, [6]);
  assert.equal(host.resource.charged, 1);
});

for (const reason of [null, false, 0, ""]) test(`output observation captures cancelled local signal once without cancelling sink ${String(reason)}`, async context => {
  const host = fixture();
  const output = await openFileOutput(host.context, "/out", { flag: "w" });
  context.after(() => output.finish());
  const local = new AbortController();
  local.abort(reason);
  let gets = 0;
  assert.equal(typeof output.descriptor!.probeRead, "function");
  await assert.rejects(output.descriptor!.probeRead!({ get signal() { gets++; return local.signal; } }), error => Object.is(error, reason));
  assert.equal(gets, 1);
  assert.equal(host.resource.probes, 0);
  await output.sink.write(Uint8Array.of(7));
  assert.equal(await output.descriptor!.probeRead!(), "ready");
  assert.equal(host.resource.charged, 1);
});

for (const retirement of ["finish", "release"] as const) test(`output ${retirement} seals observation admission and drains admitted sink work`, { timeout: 2000 }, async context => {
  const entered = deferred();
  const release = deferred();
  const host = fixture({ probe: async () => { entered.resolve(); await release.promise; return "blocked"; } });
  const output = await openFileOutput(host.context, "/out", { flag: "w" });
  context.after(async () => { release.resolve(); await output.finish(); });
  assert.equal(typeof output.descriptor!.probeRead, "function");
  const probing = output.descriptor!.probeRead!();
  await entered.promise;
  const writing = output.sink.write(Uint8Array.of(1, 2));
  const closing = retirement === "finish" ? output.finish() : output.descriptor!.release();
  await assert.rejects(output.descriptor!.probeRead!(), { code: "EBADF" });
  assert.deepEqual(host.events, ["probe"]);
  release.resolve();
  assert.equal(await probing, "blocked");
  await writing;
  await closing;
  assert.deepEqual(host.events, ["probe", "write", "close"]);
  assert.equal(host.resource.charged, 2);
  assert.equal(host.resource.closes, 1);
});

test("output reentrant finish from an observation joins that observation", { timeout: 2000 }, async context => {
  let finishing: Promise<void> | undefined;
  const host = fixture({ probe: async () => { finishing = output.finish(); return "unknown"; } });
  const output: FileOutput = await openFileOutput(host.context, "/out", { flag: "w" });
  context.after(() => output.finish());
  assert.equal(typeof output.descriptor!.probeRead, "function");
  assert.equal(await output.descriptor!.probeRead!(), "unknown");
  assert.ok(finishing);
  await finishing;
  assert.equal(host.resource.closes, 1);
  await assert.rejects(output.descriptor!.probeRead!(), { code: "EBADF" });
});

for (const reason of [null, false, 0, ""]) test(`output queued observation cancellation does not spill into sink writes ${String(reason)}`, { timeout: 2000 }, async context => {
  const entered = deferred();
  const release = deferred();
  const host = fixture({ probe: async () => { entered.resolve(); await release.promise; return "ready"; } });
  const output = await openFileOutput(host.context, "/out", { flag: "w" });
  context.after(async () => { release.resolve(); await output.finish(); });
  assert.equal(typeof output.descriptor!.probeRead, "function");
  const probing = output.descriptor!.probeRead!();
  await entered.promise;
  const local = new AbortController();
  const rejected = assert.rejects(output.descriptor!.probeRead!({ signal: local.signal }), error => Object.is(error, reason));
  const writing = output.sink.write(Uint8Array.of(9));
  local.abort(reason);
  release.resolve();
  assert.equal(await probing, "ready");
  await rejected;
  await writing;
  assert.equal(host.resource.probes, 1);
  assert.equal(host.resource.charged, 1);
  assert.deepEqual(host.resource.bytes, [9]);
});

for (const reason of [null, false, 0, ""]) test(`output abort seals observations while draining an active query ${String(reason)}`, { timeout: 2000 }, async context => {
  const entered = deferred();
  const release = deferred();
  const host = fixture({ probe: async supplied => {
    entered.resolve();
    await release.promise;
    supplied.signal?.throwIfAborted();
    return "ready";
  } });
  const output = await openFileOutput(host.context, "/out", { flag: "w" });
  context.after(async () => { release.resolve(); await Promise.allSettled([output.finish(), ...host.cleanups.map(cleanup => cleanup())]); });
  assert.equal(typeof output.descriptor!.probeRead, "function");
  const rejected = assert.rejects(output.descriptor!.probeRead!(), error => Object.is(error, reason));
  await entered.promise;
  const aborting = output.abort(reason);
  await assert.rejects(output.descriptor!.probeRead!(), error => Object.is(error, reason));
  assert.equal(host.resource.closes, 0);
  release.resolve();
  await rejected;
  await aborting;
  assert.equal(host.resource.closes, 1);
  assert.equal(host.resource.charged, 0);
  assert.equal(host.controller.signal.aborted, false);
});

for (const reason of [undefined, null, false, 0, ""]) test(`output observation cannot bypass close failure acknowledgement ${String(reason)}`, async () => {
  const host = fixture({ close: async () => { throw reason; } });
  const output = await openFileOutput(host.context, "/out", { flag: "w" });
  try {
    assert.equal(typeof output.descriptor!.probeRead, "function");
    assert.equal(await output.descriptor!.probeRead!(), "ready");
    await assert.rejects(output.finish(), error => Object.is(error, reason));
    await assert.rejects(output.descriptor!.probeRead!(), { code: "EBADF" });
    assert.deepEqual(await Promise.allSettled(host.cleanups.map(cleanup => cleanup())), [{ status: "rejected", reason }]);
    assert.equal(output.descriptor!.acknowledgeReleaseFailure(reason), true);
    assert.deepEqual(await Promise.allSettled(host.cleanups.map(cleanup => cleanup())), [{ status: "fulfilled", value: undefined }]);
    assert.equal(host.resource.closes, 1);
  } finally {
    await Promise.allSettled([output.finish(), ...host.cleanups.map(cleanup => cleanup())]);
  }
});

for (const reason of [null, false, 0, ""]) test(`output caller cancellation drains admitted query and keeps exact priority ${String(reason)}`, { timeout: 2000 }, async context => {
  const entered = deferred();
  const release = deferred();
  const host = fixture({ probe: async supplied => {
    entered.resolve();
    await release.promise;
    supplied.signal?.throwIfAborted();
    return "ready";
  } });
  const output = await openFileOutput(host.context, "/out", { flag: "w" });
  context.after(async () => { release.resolve(); await Promise.allSettled([output.finish(), ...host.cleanups.map(cleanup => cleanup())]); });
  assert.equal(typeof output.descriptor!.probeRead, "function");
  const rejected = assert.rejects(output.descriptor!.probeRead!(), error => Object.is(error, reason));
  await entered.promise;
  host.controller.abort(reason);
  assert.equal(host.resource.closes, 0);
  release.resolve();
  await rejected;
  await assert.rejects(output.finish(), error => Object.is(error, reason));
  assert.equal(host.resource.closes, 1);
  await assert.rejects(output.descriptor!.probeRead!(), error => Object.is(error, reason));
});
