import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";

import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "../../../src/fs/memory/index.js";
import type { CommandContext, InvocationCleanup } from "../../../src/contracts/index.js";
import { RandomIntegers } from "safe-bash-command-shuf/random";
import { entropy, run } from "./helpers.js";

function deferred<Value>() {
  let resolve!: (value: Value) => void;
  const promise = new Promise<Value>(accept => { resolve = accept; });
  return { promise, resolve };
}

async function fixture() {
  const memory = createMemoryFuseFileSystem();
  await writeFuseFile(memory, "/random", entropy);
  const fs = memory;
  const cleanup: InvocationCleanup[] = [];
  const context: CommandContext = {
    command: "shuf", args: [], cwd: "/", env: {}, fs, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write() {} },
    registerCleanup(callback) { cleanup.push(callback); },
  };
  return { fs, memory, context, cleanup };
}

for (const input of ["entropy", "record"]) test(`native ${input} reads leave omitted byte limits unlimited`, async () => {
  const { fs } = await fixture();
  let read = false;
  fs.read = async (_ino, _fh, _offset, maximum, options) => {
    assert.ok(options?.signal);
    assert.equal(maximum, 65536);
    if (read) return new Uint8Array();
    read = true;
    return input === "entropy" ? entropy : Buffer.from("x\n");
  };
  const args = input === "entropy" ? ["-e", "a", "b", "--random-source=/random"] : ["/random"];
  assert.equal((await run(args, undefined, undefined, { fs })).exitCode, 0);
});

test("entropy close waits for an admitted open and prohibits later reads", async () => {
  const { fs, context } = await fixture();
  const entered = deferred<void>();
  const release = deferred<void>();
  let reads = 0, closes = 0;
  const open = fs.open, close = fs.release, getattr = fs.getattr;
  fs.open = async (...args) => {
    const handle = await open(...args);
    entered.resolve();
    await release.promise;
    return handle;
  };
  fs.getattr = async (...args) => { if (args[1] !== undefined) assert.fail("closed entropy must not inspect its late handle"); return getattr(...args); };
  fs.read = async () => { reads++; return new Uint8Array(); };
  fs.release = async (...args) => { closes++; await close(...args); };
  const random = new RandomIntegers(context, "/random");
  const opening = random.open();
  const rejected = assert.rejects(opening);
  await entered.promise;
  let completed = false;
  const closing = random.close().then(() => { completed = true; });
  try {
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(completed, false);
  } finally { release.resolve(); await closing; await rejected; }
  assert.equal(reads, 0);
  assert.equal(closes, 1);
});

for (const duringOpen of [false, true]) {
  test(`entropy closes an admitted iterator without demanding bytes; reentrant=${duringOpen}`, async () => {
    const { fs, context } = await fixture();
    let returns = 0;
    const random = new RandomIntegers(context, "/random");
    const open = fs.open, release = fs.release;
    fs.open = async (...args) => {
      const handle = await open(...args);
      if (duringOpen) void random.close();
      return handle;
    };
    fs.read = async () => { assert.fail("unused entropy must not be read"); };
    fs.release = async (...args) => { returns++; await release(...args); };
    if (duringOpen) await assert.rejects(random.open());
    else await random.open();
    await random.close();
    await random.close();
    assert.equal(returns, 1);
    await assert.rejects(random.open());
    await assert.rejects(random.choose(1n));
  });
}

test("entropy close interrupts a pending native read before releasing its handle", async () => {
  const { fs, context } = await fixture();
  const entered = deferred<void>();
  let returns = 0, finished = false;
  fs.read = async (_ino, _fh, _offset, _maximum, options) => {
    entered.resolve();
    await new Promise<void>(resolve => options!.signal!.addEventListener("abort", () => resolve(), { once: true }));
    await new Promise<void>(resolve => setImmediate(resolve));
    finished = true;
    return new Uint8Array();
  };
  const release = fs.release;
  fs.release = async (...args) => { assert.equal(finished, true); returns++; await release(...args); };
  const random = new RandomIntegers(context, "/random");
  await random.open();
  const choosing = assert.rejects(random.choose(2n));
  await entered.promise;
  await random.close();
  await choosing;
  assert.equal(returns, 1);
  assert.equal(context.signal.aborted, false);
});

test("native entropy is not read before repeat output truncates its alias", async () => {
  const { fs, memory } = await fixture();
  const result = await run(["-ern1", "a", "b", "--random-source=/random", "-o/random"], undefined, undefined, { fs });
  assert.equal(result.exitCode, 1);
  assert.equal(result.stderr, "shuf: '/random': end of file\n");
  assert.equal((await readFuseFile(memory, "/random")).length, 0);
});

test("single-choice entropy is opened but never read", async () => {
  const { fs } = await fixture();
  fs.read = async () => { assert.fail("unused entropy must not be loaded"); };
  assert.equal((await run(["-e", "x", "--random-source=/random"], undefined, undefined, { fs })).exitCode, 0);
});

test("oversized native entropy is rejected before copying", async () => {
  const { fs, context } = await fixture();
  fs.read = async (_ino, _fh, _offset, maximum) => { assert.equal(maximum, 2); return Uint8Array.of(1, 2, 3); };
  const random = new RandomIntegers(context, "/random", 2);
  await random.open();
  try { await assert.rejects(random.choose(2n), { message: "shuf: maxInputBytes limit exceeded\n" }); }
  finally { await random.close(); }
});

test("reentrant input closure retires a late admitted handle", async () => {
  const { fs, cleanup } = await fixture();
  let returns = 0;
  const open = fs.open, release = fs.release;
  fs.open = async (...args) => {
    const handle = await open(...args);
    for (const close of cleanup) void close();
    return handle;
  };
  fs.read = async () => { assert.fail("closed input must not be read"); };
  fs.release = async (...args) => { returns++; await release(...args); };
  const outcome = await run(["/random"], undefined, undefined, { fs, registerCleanup(callback) { cleanup.push(callback); } }).then(result => ({result}), error => ({error}));
  assert.ok("error" in outcome || outcome.result.exitCode !== 0);
  assert.equal(returns, 1);
});
