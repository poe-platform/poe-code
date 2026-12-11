import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, FsError, type FuseFileSystem, type FsOptions } from "@poe-code/safe-fs";
import type { InvocationCleanup } from "../../src/contracts/command.js";
import { openCommandFile, type CommandFileDescriptor } from "../../src/contracts/filesystem-descriptor.js";
import { bindFileOutputBudget } from "../../src/contracts/filesystem-output.js";

type Readiness = "ready" | "blocked" | "unknown";
function deferred<Value = void>() {
  let resolve!: (value: Value) => void;
  const promise = new Promise<Value>(done => { resolve = done; });
  return { promise, resolve };
}
function fixture(options: {
  probe?: (options: FsOptions) => Promise<Readiness>;
  decorate?: (filesystem: FuseFileSystem) => void;
  close?: () => Promise<void>;
} = {}) {
  const memory = createMemoryFuseFileSystem(), backing = memory;
  const controller = new AbortController(), cleanups: InvocationCleanup[] = [], events: string[] = [];
  const resource = { probes: 0, closes: 0, charges: 0 };
  const fs: FuseFileSystem = {
    ...backing,
    async create(...args) { assert.equal(cleanups.length, resource.closes + 1); return backing.create!(...args); },
    async probeRead(ino, fh, supplied = {}) {
      assert.equal(this, fs);
      await backing.getattr(ino, fh, supplied);
      resource.probes++; events.push("probe");
      return options.probe ? options.probe(supplied) : "ready";
    },
    async getattr(ino, fh, supplied) { if (fh !== undefined) events.push("stat"); return backing.getattr(ino, fh, supplied); },
    async release(...args) { resource.closes++; events.push("close"); await options.close?.(); await backing.release(...args); },
  };
  options.decorate?.(fs);
  const context = { fs, signal: controller.signal, registerCleanup: (cleanup: InvocationCleanup) => { cleanups.push(cleanup); } };
  bindFileOutputBudget(context, sink => sink, async (_chunk, write) => { resource.charges++; return write(); });
  return { context, controller, resource, events, cleanups };
}
for (const access of ["read", "write", "readwrite"] as const) for (const readiness of ["ready", "blocked", "unknown"] as const) {
  test(`native ${access} observation preserves ${readiness} without IO or byte charging`, async context => {
    const host = fixture({ probe: async () => readiness });
    const descriptor = await openCommandFile(host.context, "/retained", { access, flag: "wx" });
    context.after(() => descriptor.release());
    assert.equal(await descriptor.probeRead!(), readiness);
    assert.deepEqual(host.events, ["probe"]);
    assert.equal(host.resource.charges, 0);
    if (access === "write") await assert.rejects(descriptor.read(0n, 1), { code: "EBADF" });
  });
}
test("native observation captures its method and receiver once", async context => {
  let gets = 0;
  const host = fixture({ decorate(fs) {
    const original = fs.probeRead!;
    Object.defineProperty(fs, "probeRead", { configurable: true, get() { gets++; return original; } });
  } });
  const descriptor = await openCommandFile(host.context, "/retained", { access: "read", flag: "wx" });
  context.after(() => descriptor.release());
  assert.equal(gets, 1);
  Object.defineProperty(host.context.fs, "probeRead", { get() { throw new Error("method must be captured"); } });
  assert.equal(await descriptor.probeRead!(), "ready");
  assert.equal(await descriptor.probeRead!(), "ready");
  assert.equal(gets, 1);
});
test("native observation absence stays distinct from unknown and ENOTSUP", async context => {
  const host = fixture();
  delete host.context.fs.probeRead;
  const absent = await openCommandFile(host.context, "/absent", { access: "read", flag: "wx" });
  context.after(() => absent.release());
  assert.equal(absent.probeRead, undefined);
  await absent.release();
  host.context.fs.probeRead = async () => { throw new FsError("ENOTSUP"); };
  const unsupported = await openCommandFile(host.context, "/unsupported", { access: "read", flag: "wx" });
  context.after(() => unsupported.release());
  await assert.rejects(unsupported.probeRead!(), { code: "ENOTSUP" });
});
for (const method of [null, false, 1]) test(`native observation refuses noncallable ${String(method)} and releases once`, async () => {
  const host = fixture({ decorate(fs) { Object.defineProperty(fs, "probeRead", { value: method }); } });
  await assert.rejects(openCommandFile(host.context, "/retained", { access: "read", flag: "wx" }), { code: "ENOTSUP", syscall: "probeRead" });
  await Promise.all(host.cleanups.map(cleanup => cleanup()));
  assert.equal(host.resource.closes, 1);
});
for (const reason of [undefined, null, false, 0, ""]) test(`command drains acquisition after advertised getter throws ${String(reason)}`, async () => {
  const host = fixture({ decorate(descriptor) {
    Object.defineProperty(descriptor, "probeRead", { get() { throw reason; } });
  } });
  try {
    await assert.rejects(openCommandFile(host.context, "/retained", { access: "read", flag: "wx" }), error => Object.is(error, reason));
  } finally {
    await Promise.all(host.cleanups.map(cleanup => cleanup()));
  }
  assert.equal(host.resource.closes, 1);
});

for (const invalid of [undefined, null, false, 0, "READY", "", {}, ["ready"]]) test(`command validates raw provider observation result ${JSON.stringify(invalid)}`, async context => {
  const host = fixture({ decorate(descriptor) {
    Object.defineProperty(descriptor, "probeRead", { value: async () => invalid });
  } });
  const descriptor = await openCommandFile(host.context, "/retained", { access: "read", flag: "wx" });
  context.after(() => descriptor.release());
  assert.equal(typeof descriptor.probeRead, "function");
  await assert.rejects(descriptor.probeRead!(), { code: "EIO", syscall: "probeRead" });
});

for (const reason of [undefined, null, false, 0, ""]) test(`command preserves exact probe rejection ${String(reason)} without poisoning the queue`, async context => {
  let fail = true;
  const host = fixture({ probe: async () => { if (fail) throw reason; return "blocked"; } });
  const descriptor = await openCommandFile(host.context, "/retained", { access: "read", flag: "wx" });
  context.after(() => descriptor.release());
  assert.equal(typeof descriptor.probeRead, "function");
  await assert.rejects(descriptor.probeRead!(), error => Object.is(error, reason));
  fail = false;
  assert.equal(await descriptor.probeRead!(), "blocked");
});

for (const reason of [null, false, 0, ""]) test(`command captures forwarded cancellation once and isolates it ${String(reason)}`, async context => {
  const host = fixture();
  const descriptor = await openCommandFile(host.context, "/retained", { access: "read", flag: "wx" });
  context.after(() => descriptor.release());
  const local = new AbortController();
  local.abort(reason);
  let gets = 0;
  assert.equal(typeof descriptor.probeRead, "function");
  await assert.rejects(descriptor.probeRead!({ get signal() { gets++; return local.signal; } }), error => Object.is(error, reason));
  assert.equal(gets, 1);
  assert.equal(host.resource.probes, 0);
  assert.equal(await descriptor.probeRead!(), "ready");
});

test("command serializes observations with stat and drains admitted work before close", { timeout: 2000 }, async context => {
  const entered = deferred();
  const release = deferred();
  const host = fixture({ probe: async () => { entered.resolve(); await release.promise; return "blocked"; } });
  const descriptor = await openCommandFile(host.context, "/retained", { access: "read", flag: "wx" });
  context.after(async () => { release.resolve(); await descriptor.release(); });
  assert.equal(typeof descriptor.probeRead, "function");
  const probing = descriptor.probeRead!();
  await entered.promise;
  const statting = descriptor.getattr();
  const closing = descriptor.release();
  assert.equal(descriptor.release(), closing);
  await assert.rejects(descriptor.probeRead!(), { code: "EBADF" });
  assert.deepEqual(host.events, ["probe"]);
  release.resolve();
  assert.equal(await probing, "blocked");
  await statting;
  await closing;
  assert.deepEqual(host.events, ["probe", "stat", "close"]);
  assert.equal(host.resource.closes, 1);
});

test("command reentrant close admission drains the current observation", { timeout: 2000 }, async context => {
  let closing: Promise<void> | undefined;
  const host = fixture({ probe: async () => { closing = descriptor.release(); return "unknown"; } });
  const descriptor: CommandFileDescriptor = await openCommandFile(host.context, "/retained", { access: "read", flag: "wx" });
  context.after(() => descriptor.release());
  assert.equal(typeof descriptor.probeRead, "function");
  assert.equal(await descriptor.probeRead!(), "unknown");
  assert.ok(closing);
  await closing;
  assert.deepEqual(host.events, ["probe", "close"]);
  await assert.rejects(descriptor.probeRead!(), { code: "EBADF" });
});

for (const reason of [null, false, 0, ""]) test(`command queued probe cancellation does not affect an admitted peer ${String(reason)}`, { timeout: 2000 }, async context => {
  const entered = deferred();
  const release = deferred();
  const host = fixture({ probe: async () => { entered.resolve(); await release.promise; return "ready"; } });
  const descriptor = await openCommandFile(host.context, "/retained", { access: "read", flag: "wx" });
  context.after(async () => { release.resolve(); await descriptor.release(); });
  assert.equal(typeof descriptor.probeRead, "function");
  const first = descriptor.probeRead!();
  await entered.promise;
  const local = new AbortController();
  const rejected = assert.rejects(descriptor.probeRead!({ signal: local.signal }), error => Object.is(error, reason));
  const peer = descriptor.probeRead!();
  local.abort(reason);
  release.resolve();
  assert.equal(await first, "ready");
  await rejected;
  assert.equal(await peer, "ready");
  assert.equal(host.resource.probes, 2);
  assert.equal(host.resource.closes, 0);
});

for (const reason of [null, false, 0, ""]) test(`command caller cancellation drains active observation ${String(reason)}`, { timeout: 2000 }, async context => {
  const entered = deferred();
  const release = deferred();
  const host = fixture({ probe: async supplied => {
    entered.resolve();
    await release.promise;
    supplied.signal?.throwIfAborted();
    return "ready";
  } });
  const descriptor = await openCommandFile(host.context, "/retained", { access: "read", flag: "wx" });
  context.after(async () => { release.resolve(); await descriptor.release(); });
  assert.equal(typeof descriptor.probeRead, "function");
  const probing = descriptor.probeRead!();
  const rejected = assert.rejects(probing, error => Object.is(error, reason));
  await entered.promise;
  host.controller.abort(reason);
  const closing = descriptor.release();
  assert.equal(host.resource.closes, 0);
  release.resolve();
  await rejected;
  await closing;
  assert.equal(host.resource.closes, 1);
  await assert.rejects(descriptor.probeRead!(), error => Object.is(error, reason));
});
