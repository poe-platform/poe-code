import { openFuseFile, setattrFusePath, readFuseFile, removeFusePath, type FuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/runtime-core";


import assert from "node:assert/strict";
import test from "node:test";

import { FsError } from "../../../../src/contracts/errors.js";
import { shellValueBytes } from "../../../../src/contracts/value.js";
import { createMemoryFuseFileSystem } from "../../../../src/fs/memory/index.js";
import { prepareFileInput, ShellInput, type ShellInputOptions } from "../../../../src/shell/input.js";
import { Budget, defaultLimits } from "../../../../src/shell/runtime.js";

function deferred<Value>() {
  let resolve!: (value: Value) => void;
  const promise = new Promise<Value>(done => { resolve = done; });
  return { promise, resolve };
}

function intercept<Target extends object>(target: Target, overrides: Partial<Target>): Target {
  return new Proxy(target, { get(original, key) {
    if (Object.hasOwn(overrides, key)) return Reflect.get(overrides, key);
    const value: unknown = Reflect.get(original, key, original);
    return typeof value === "function" ? value.bind(original) : value;
  } });
}

interface Hooks {
  read?: FuseFileSystem["read"];
  close?: FuseFileSystem["release"];
}

async function retained(initial: Uint8Array = new Uint8Array()) {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const budget = new Budget({ ...defaultLimits, maxWallClockMs: 2000 }, controller.signal);
  await writeFuseFile(fs, "/input", initial);
  const hooks: Hooks = {}, cleanups: (() => void | Promise<void>)[] = [], allowedCleanup: unknown[] = [];
  let opens = 0, reads = 0, stats = 0, closes = 0;
  const core = fs;
  let position = 0n;
  const observed: FuseFileSystem = intercept(core, {
    async open(...args) { opens++; return core.open(...args); },
    async getattr(...args) { if (args[1] !== undefined) stats++; return core.getattr(...args); },
    async read(...args) {
      reads++;
      assert.equal(args[2], position, "Retained input must preserve its shared position");
      const bytes = await (hooks.read ?? core.read)(...args);
      position += BigInt(bytes.length);
      return bytes;
    },
    async release(...args) { closes++; await (hooks.close ?? core.release)(...args); },
  });
  const prepared = await prepareFileInput({ fs: observed, signal: budget.signal, registerCleanup(cleanup) { cleanups.push(cleanup); } }, "/input", budget);
  const input = new ShellInput(prepared.source, budget, budget.signal, prepared.options);
  return { fs, budget, controller, hooks, prepared, input, allowedCleanup,
    get opens() { return opens; }, get reads() { return reads; }, get stats() { return stats; }, get closes() { return closes; },
    position() { return position; },
    async close() {
      try {
        const outcomes = await Promise.allSettled([input.close(), prepared.close(), ...cleanups.map(cleanup => Promise.resolve().then(cleanup))]);
        for (const outcome of outcomes) if (outcome.status === "rejected") {
          assert.ok(controller.signal.aborted && Object.is(outcome.reason, controller.signal.reason) || allowedCleanup.some(reason => Object.is(reason, outcome.reason)), "Unexpected cleanup failure");
        }
        assert.equal(closes, 1);
        assert.deepEqual(budget.values.usage, { bytes: 0, slots: 0 });
      } finally { budget.close(); budget.values.close(); }
    },
  };
}

async function record(input: ShellInput, bytes: Uint8Array, reason: "eof" | "delimiter") {
  const result = await input.record();
  try {
    assert.equal(result.reason, reason);
    assert.deepEqual(shellValueBytes(result.shellValue), bytes);
  } finally { await result.release(); }
}

for (const kind of ["line", "record", "sourceLine", "next"] as const) test(`EOF review: ${kind} starts a fresh serialized read on the same regular descriptor`, async context => {
  const subject = await retained();
  context.after(() => subject.close());
  assert.equal(subject.prepared.options.eof, "retryable");
  assert.equal(subject.prepared.options.provenance, "regular");
  await record(subject.input, new Uint8Array(), "eof");
  const reads = subject.reads;
  await writeFuseFile(subject.fs, "/input", Uint8Array.of(255, 10), {flag:'a'});
  for (let index = 0; index < 3; index++) assert.equal(subject.input.readiness(), "eof");
  assert.equal(subject.reads, reads);
  if (kind === "line") {
    const result = await subject.input.line(true);
    try { assert.deepEqual(shellValueBytes(result.shellValue), Uint8Array.of(255)); assert.equal(result.reason, "delimiter"); }
    finally { await result.release(); }
  } else if (kind === "record") await record(subject.input, Uint8Array.of(255, 10), "delimiter");
  else if (kind === "sourceLine") assert.deepEqual(await subject.input.sourceLine(), Uint8Array.of(255, 10));
  else assert.deepEqual(await subject.input.next(), { done: false, value: Uint8Array.of(255, 10) });
  assert.equal(await subject.position(), 2n);
  assert.equal(subject.reads, reads + 1);
  assert.equal(subject.opens, 1);
  assert.equal(subject.stats, 1);
  assert.equal(subject.closes, 0);
});

test("EOF review: zero-count read never retries the descriptor and append remains readable", async context => {
  const subject = await retained();
  context.after(() => subject.close());
  await record(subject.input, new Uint8Array(), "eof");
  const result = await subject.input.line(true, { count: 0, timeoutMs: 0.001 });
  try { assert.equal(result.reason, "count"); assert.equal(result.terminated, true); }
  finally { await result.release(); }
  assert.equal(subject.reads, 1);
  await writeFuseFile(subject.fs, "/input", Uint8Array.of(65, 0, 255, 10), {flag:'a'});
  await record(subject.input, Uint8Array.of(65, 0, 255, 10), "delimiter");
  assert.equal(await subject.position(), 4n);
});

test("EOF review: next cannot overtake a queued record over retained bytes", async context => {
  const subject = await retained(Uint8Array.of(65, 10, 255, 10));
  context.after(() => subject.close());
  await record(subject.input, Uint8Array.of(65, 10), "delimiter");
  assert.equal(subject.input.readiness(), "ready");
  assert.equal(subject.input.bufferedBytes, 2);
  const first = subject.input.record();
  assert.equal(subject.input.readiness(), "blocked");
  assert.equal(subject.input.bufferedBytes, 0);
  const second = subject.input.next();
  const result = await first;
  try {
    assert.equal(result.reason, "delimiter");
    assert.deepEqual(shellValueBytes(result.shellValue), Uint8Array.of(255, 10));
  } finally { await result.release(); }
  assert.deepEqual(await second, { done: true, value: undefined });
  assert.equal(subject.input.readiness(), "eof");
  assert.equal(subject.input.bufferedBytes, 0);
  assert.equal(await subject.position(), 4n);
  assert.equal(subject.opens, 1);
  assert.equal(subject.reads, 2);
});

for (const firstKind of ["record", "next"] as const) test(`EOF review: ${firstKind} completion keeps later retained reads serialized`, async context => {
  const subject = await retained(Uint8Array.of(65, 10, 66, 10, 67, 10));
  const entered = deferred<void>(), gate = deferred<void>();
  context.after(() => subject.close());
  subject.hooks.read = async (...args) => {
    if (subject.reads === 2) { entered.resolve(); await gate.promise; }
    return subject.fs.read(args[0], args[1], args[2], Math.min(args[3], 2), args[4]);
  };
  const first = firstKind === "record" ? record(subject.input, Uint8Array.of(65, 10), "delimiter")
    : subject.input.next().then(result => { assert.deepEqual(result, { done: false, value: Uint8Array.of(65, 10) }); });
  const second = record(subject.input, Uint8Array.of(66, 10), "delimiter");
  try {
    await first;
    await entered.promise;
    assert.equal(subject.input.readiness(), "blocked");
    const third = subject.input.next();
    assert.equal(subject.reads, 2);
    gate.resolve();
    await second;
    assert.deepEqual(await third, { done: false, value: Uint8Array.of(67, 10) });
    assert.deepEqual(await subject.input.next(), { done: true, value: undefined });
    assert.equal(subject.input.readiness(), "eof");
    assert.equal(subject.input.bufferedBytes, 0);
    assert.equal(subject.reads, 4);
    assert.equal(await subject.position(), 6n);
  } finally { gate.resolve(); await Promise.all([first, second]); }
});

test("EOF review: unlink and replacement cannot redirect a retained reader or its alias", async context => {
  const subject = await retained();
  const alias = new ShellInput(subject.input, subject.budget);
  const writer = await openFuseFile(subject.fs, "/input", {flag:"a",writeOperation:"append"});
  context.after(async () => { await alias.close(); await writer.release(); await subject.close(); });
  await record(alias, new Uint8Array(), "eof");
  await removeFusePath(subject.fs, "/input");
  await writeFuseFile(subject.fs, "/input", Buffer.from("replacement\n"));
  await subject.fs.append!(writer.ino, writer.fh, Uint8Array.of(255, 0, 10));
  await record(alias, Uint8Array.of(255, 0, 10), "delimiter");
  await alias.close();
  await record(subject.input, new Uint8Array(), "eof");
  await subject.fs.append!(writer.ino, writer.fh, Uint8Array.of(128, 10));
  await record(subject.input, Uint8Array.of(128, 10), "delimiter");
  assert.equal(await subject.position(), 5n);
  assert.equal(subject.opens, 1);
  assert.equal(subject.stats, 1);
  assert.deepEqual(Buffer.from(await readFuseFile(subject.fs, "/input")), Buffer.from("replacement\n"));
});

test("EOF review: truncate and regrow preserve byte offset and counted-read remainder", async context => {
  const subject = await retained(Uint8Array.of(255, 10));
  context.after(() => subject.close());
  await record(subject.input, Uint8Array.of(255, 10), "delimiter");
  await record(subject.input, new Uint8Array(), "eof");
  await setattrFusePath(subject.fs, "/input", {size:0n});
  await writeFuseFile(subject.fs, "/input", Uint8Array.of(88, 88, 195, 169, 0, 255, 10));
  const counted = await subject.input.line(true, { count: 2, byteCount: true });
  try { assert.equal(counted.reason, "count"); assert.deepEqual(shellValueBytes(counted.shellValue), Uint8Array.of(195, 169)); }
  finally { await counted.release(); }
  await record(subject.input, Uint8Array.of(0, 255, 10), "delimiter");
  assert.equal(await subject.position(), 7n);
  assert.equal(subject.opens, 1);
});

test("EOF review: an unreleased partial EOF record owns its bytes across later descriptor-buffer reuse", async context => {
  const subject = await retained(Uint8Array.of(255, 0, 254));
  context.after(() => subject.close());
  const partial = await subject.input.record();
  try {
    assert.equal(partial.reason, "eof");
    assert.deepEqual(shellValueBytes(partial.shellValue), Uint8Array.of(255, 0, 254));
    await writeFuseFile(subject.fs, "/input", Uint8Array.of(128, 10), {flag:'a'});
    await record(subject.input, Uint8Array.of(128, 10), "delimiter");
    assert.deepEqual(shellValueBytes(partial.shellValue), Uint8Array.of(255, 0, 254));
    assert.equal(await subject.position(), 5n);
    assert.equal(subject.opens, 1);
  } finally { await partial.release(); }
});

for (const reason of [false, null, 0, ""]) test(`EOF review: canceled queued operation ${JSON.stringify(reason)} never clears another operation's EOF`, async () => {
  const budget = new Budget({ ...defaultLimits, maxWallClockMs: 2000 });
  const entered = deferred<void>(), gate = deferred<void>(), local = new AbortController();
  let pulls = 0;
  const owner = new ShellInput({ [Symbol.asyncIterator]() { return {
    async next() {
      pulls++;
      if (pulls === 1) { entered.resolve(); await gate.promise; return { done: true as const, value: undefined }; }
      return { done: false as const, value: Uint8Array.of(255, 10) };
    },
  }; } }, budget, budget.signal, { provenance: "regular", eof: "retryable" });
  const alias = new ShellInput(owner, budget, local.signal);
  try {
    const active = record(owner, new Uint8Array(), "eof");
    await entered.promise;
    const queued = assert.rejects(alias.record(), error => Object.is(error, reason));
    local.abort(reason);
    await queued;
    assert.equal(pulls, 1);
    gate.resolve();
    await active;
    await record(owner, Uint8Array.of(255, 10), "delimiter");
    assert.equal(pulls, 2);
  } finally { gate.resolve(); await alias.close(); await owner.close(); budget.close(); budget.values.close(); }
});

for (const reason of [false, null, 0, ""]) test(`EOF review: a locally canceled pending EOF ${JSON.stringify(reason)} remains one visible result before retry`, async () => {
  const budget = new Budget({ ...defaultLimits, maxWallClockMs: 2000 });
  const entered = deferred<void>(), gate = deferred<void>(), local = new AbortController();
  let pulls = 0, returns = 0;
  const owner = new ShellInput({ [Symbol.asyncIterator]() { return {
    async next() {
      pulls++;
      if (pulls === 1) return { done: true as const, value: undefined };
      if (pulls === 2) { entered.resolve(); await gate.promise; return { done: true as const, value: undefined }; }
      return { done: false as const, value: Uint8Array.of(254, 10) };
    },
    async return() { returns++; return { done: true as const, value: undefined }; },
  }; } }, budget, budget.signal, { provenance: "regular", eof: "retryable" });
  const alias = new ShellInput(owner, budget, local.signal);
  try {
    await record(owner, new Uint8Array(), "eof");
    const reading = assert.rejects(alias.record(), error => Object.is(error, reason));
    await entered.promise;
    local.abort(reason);
    await reading;
    await alias.close();
    assert.equal(returns, 0);
    gate.resolve();
    await record(owner, new Uint8Array(), "eof");
    assert.equal(pulls, 2);
    await record(owner, Uint8Array.of(254, 10), "delimiter");
    assert.equal(pulls, 3);
  } finally { gate.resolve(); await alias.close(); await owner.close(); assert.equal(returns, 1); budget.close(); budget.values.close(); }
});

for (const reason of [false, null, 0, ""]) test(`EOF review: root cancellation ${JSON.stringify(reason)} drains admitted retained retry before descriptor cleanup`, async context => {
  const subject = await retained();
  const entered = deferred<void>(), gate = deferred<void>();
  context.after(() => subject.close());
  await record(subject.input, new Uint8Array(), "eof");
  subject.hooks.read = async (...args) => {
    entered.resolve();
    await gate.promise;
    return subject.fs.read(...args);
  };
  const reading = assert.rejects(subject.input.record(), error => Object.is(error, reason));
  await entered.promise;
  const queued = assert.rejects(subject.input.record(), error => Object.is(error, reason));
  subject.controller.abort(reason);
  let settled = false;
  const closing = subject.prepared.close();
  void closing.then(() => { settled = true; }, () => { settled = true; });
  const closed = assert.rejects(closing, error => Object.is(error, reason));
  try {
    await Promise.all([reading, queued]);
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(settled, false);
    assert.equal(subject.closes, 0);
  } finally { gate.resolve(); await closed; }
  assert.equal(subject.reads, 2);
  assert.equal(subject.closes, 1);
  await assert.rejects(subject.input.record(), error => Object.is(error, reason));
});

for (const target of ["cursor", "prepared"] as const) test(`EOF review: ${target} close after EOF awaits descriptor close and rejects further reads`, async context => {
  const subject = await retained();
  const entered = deferred<void>(), gate = deferred<void>();
  context.after(() => subject.close());
  await record(subject.input, new Uint8Array(), "eof");
  subject.hooks.close = async (...args) => { entered.resolve(); await gate.promise; await subject.fs.release(...args); };
  const closing = target === "cursor" ? subject.input.close() : subject.prepared.close();
  let settled = false;
  void closing.then(() => { settled = true; }, () => { settled = true; });
  try {
    await entered.promise;
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(settled, false);
    const rejected = target === "cursor" ? subject.input.record() : subject.prepared.source[Symbol.asyncIterator]().next();
    await assert.rejects(rejected);
    assert.equal(subject.reads, 1);
  } finally { gate.resolve(); await closing; }
  assert.equal(subject.closes, 1);
});

for (const reason of [false, null, 0, "", new FsError("ENOTSUP"), new FsError("EIO")]) test(`EOF review: post-EOF descriptor failure ${String(reason)} remains exact and never reopens or falls back`, async context => {
  const subject = await retained();
  context.after(() => subject.close());
  await record(subject.input, new Uint8Array(), "eof");
  subject.hooks.read = async () => { throw reason; };
  await assert.rejects(subject.input.record(), error => Object.is(error, reason));
  assert.throws(() => subject.input.readiness(), error => Object.is(error, reason));
  await assert.rejects(subject.prepared.source[Symbol.asyncIterator]().next(), { code: "EBADF" });
  assert.equal(subject.opens, 1);
  assert.equal(subject.stats, 1);
  assert.equal(subject.reads, 2);
  assert.equal(subject.closes, 1);
});

for (const reason of [false, null, new Error("close after EOF")]) test(`EOF review: explicit close failure after EOF ${String(reason)} stays idempotent and exact`, async context => {
  const subject = await retained();
  context.after(() => subject.close());
  await record(subject.input, new Uint8Array(), "eof");
  subject.allowedCleanup.push(reason);
  subject.hooks.close = async (...args) => { await subject.fs.release(...args); throw reason; };
  const first = subject.input.close();
  assert.equal(subject.input.close(), first);
  await assert.rejects(first, error => Object.is(error, reason));
  await assert.rejects(subject.prepared.close(), error => Object.is(error, reason));
  assert.equal(subject.closes, 1);
});

for (const provenance of ["regular", "stream", "unknown"] as const) test(`EOF review: default-terminal ${provenance} policy stays terminal across all reader APIs`, async () => {
  const budget = new Budget({ ...defaultLimits, maxWallClockMs: 2000 });
  let pulls = 0;
  const options: ShellInputOptions = { provenance };
  const input = new ShellInput({ [Symbol.asyncIterator]() { return {
    async next() { pulls++; return pulls === 1 ? { done: true as const, value: undefined } : { done: false as const, value: Uint8Array.of(88, 10) }; },
  }; } }, budget, budget.signal, options);
  try {
    await record(input, new Uint8Array(), "eof");
    assert.equal((await input.next()).done, true);
    assert.equal(await input.sourceLine(), undefined);
    const result = await input.line(true);
    try { assert.equal(result.reason, "eof"); assert.equal(result.value, ""); }
    finally { await result.release(); }
    assert.equal(pulls, 1);
    assert.equal(input.readiness(), "eof");
  } finally { await input.close(); budget.close(); budget.values.close(); }
});
