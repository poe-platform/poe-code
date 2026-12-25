import assert from "node:assert/strict";
import { test } from "node:test";
import { createRustWasmBash } from "./index.js";

for (const limit of [0, 1]) {
  test(`wall-clock quota ${limit} stops a pending sleep before subsequent writes`, {skip: !WebAssembly.Suspending}, async t => {
    const bash = await createRustWasmBash({forceNative: true});
    const controller = new AbortController();
    t.mock.timers.enable({apis: ["Date", "setTimeout"], now: 1000});
    let outcome;
    const run = bash.exec("printf before >/before; sleep 0.05; printf done >/after", {
      signal: controller.signal, limits: {maxWallClockMs: limit},
    }).then(result => { outcome = result; }, error => { outcome = error; });
    try {
      await new Promise(resolve => setImmediate(resolve));
      t.mock.timers.tick(limit);
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(outcome?.name, "ShellLimitError");
      assert.equal(outcome.limit, "maxWallClockMs");
      assert.equal(bash.execSync("test -e /after").exitCode, 1);
      assert.equal(bash.execSync("test -e /before").exitCode, limit === 0 ? 1 : 0);
      t.mock.timers.tick(100);
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(bash.execSync("test -e /after").exitCode, 1);
      assert.equal((await bash.exec("printf usable")).stdout, "usable");
    } finally { controller.abort(); await run; await bash.dispose(); }
  });
}

test("wall-clock deadlines are per invocation, inherit defaults, and allow overrides", {skip: !WebAssembly.Suspending}, async t => {
  const bash = await createRustWasmBash({forceNative: true, limits: {maxWallClockMs: 10}});
  const controller = new AbortController();
  t.mock.timers.enable({apis: ["Date", "setTimeout"], now: 1000});
  const outcomes = [];
  const runs = [undefined, 20, Infinity].map((limit, i) => bash.exec(`sleep 0.03; printf done > /after${i}`, {
    signal: controller.signal, limits: {maxWallClockMs: limit},
  }).then(result => { outcomes[i] = result; }, error => { outcomes[i] = error; }));
  try {
    await new Promise(resolve => setImmediate(resolve));
    t.mock.timers.tick(10);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(outcomes[0]?.limit, "maxWallClockMs");
    assert.equal(outcomes[1], undefined);
    assert.equal(outcomes[2], undefined);
    t.mock.timers.tick(10);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(outcomes[1]?.limit, "maxWallClockMs");
    assert.equal(outcomes[2], undefined);
    t.mock.timers.tick(10);
    await Promise.all(runs);
    assert.equal(outcomes[2].exitCode, 0);
    assert.equal(bash.execSync("test -e /after0 || test -e /after1").exitCode, 1);
    assert.equal(bash.execSync("cat /after2").stdout, "done");
    await assert.rejects(bash.exec("printf late", {limits: {maxWallClockMs: 0}}), {limit: "maxWallClockMs"});
    assert.equal((await bash.exec("printf usable")).stdout, "usable");
  } finally { controller.abort(); await Promise.all(runs); await bash.dispose(); }
});

test("wall-clock deadline spans consecutive sleeps and clears both timers", {skip: !WebAssembly.Suspending}, async t => {
  const bash = await createRustWasmBash({forceNative: true});
  const controller = new AbortController();
  t.mock.timers.enable({apis: ["Date", "setTimeout"], now: 1000});
  const cleared = t.mock.method(globalThis, "clearTimeout");
  const run = bash.exec("sleep 0.006; printf middle >/middle; sleep 0.006; printf late >/late", {
    signal: controller.signal, limits: {maxWallClockMs: 10},
  });
  const rejected = assert.rejects(run, {name: "ShellLimitError", limit: "maxWallClockMs"});
  try {
    t.mock.timers.tick(6);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(bash.execSync("cat /middle").stdout, "middle");
    t.mock.timers.tick(4);
    await rejected;
    assert.equal(bash.execSync("test -e /late").exitCode, 1);
    assert.equal(cleared.mock.callCount(), 3);
  } finally { controller.abort(); await rejected; await bash.dispose(); }
});

test("caller cancellation retains its reason and retires a large wall-clock deadline", {skip: !WebAssembly.Suspending}, async t => {
  const bash = await createRustWasmBash({forceNative: true});
  const controller = new AbortController(), reason = new Error("caller stopped");
  t.mock.timers.enable({apis: ["Date", "setTimeout"], now: 1000});
  const timers = t.mock.method(globalThis, "setTimeout");
  const cleared = t.mock.method(globalThis, "clearTimeout");
  const run = bash.exec("sleep 60; printf late >/late", {
    signal: controller.signal, limits: {maxWallClockMs: 0x80000000},
  });
  const rejected = assert.rejects(run, error => error === reason);
  try {
    assert.equal(timers.mock.calls[0].arguments[1], 0x7fffffff);
    controller.abort(reason);
    await rejected;
    assert.equal(cleared.mock.callCount(), 2);
    assert.equal(bash.execSync("test -e /late").exitCode, 1);
  } finally { controller.abort(reason); await rejected; await bash.dispose(); }
});

test("wall-clock deadline interrupts pending stdin without a caller signal", async t => {
  const bash = await createRustWasmBash({forceNative: true});
  t.mock.timers.enable({apis: ["Date", "setTimeout"], now: 1000});
  let closed = 0;
  const stdin = {[Symbol.asyncIterator]() { return this; },
    next() { return new Promise(() => {}); },
    async return() { closed++; return {done: true}; },
  };
  const run = assert.rejects(bash.exec("cat; printf late >/late", {stdin, limits: {maxWallClockMs: 5}}), {limit: "maxWallClockMs"});
  try {
    await new Promise(resolve => setImmediate(resolve));
    t.mock.timers.tick(5);
    await run;
    assert.equal(closed, 1);
    assert.equal(bash.execSync("test -e /late").exitCode, 1);
  } finally { await bash.dispose(); }
});

test("wall-clock quota also cancels the non-JSPI sleep fallback", async t => {
  t.mock.method(WebAssembly, "Suspending", undefined);
  t.mock.method(WebAssembly, "promising", undefined);
  const bash = await createRustWasmBash({forceNative: true});
  t.mock.timers.enable({apis: ["Date", "setTimeout"], now: 1000});
  const controller = new AbortController();
  const rejected = assert.rejects(bash.exec("sleep 0.05; printf late >/late", {
    signal: controller.signal, limits: {maxWallClockMs: 1},
  }), {limit: "maxWallClockMs"});
  try {
    t.mock.timers.tick(1);
    await rejected;
    assert.equal(bash.execSync("test -e /late").exitCode, 1);
  } finally { controller.abort(); await rejected; await bash.dispose(); }
});

test("unrestricted host sleeps and no-signal virtual sleeps retain their behavior", {skip: !WebAssembly.Suspending}, async t => {
  const bash = await createRustWasmBash({forceNative: true});
  t.mock.timers.enable({apis: ["Date", "setTimeout"], now: 1000});
  const controller = new AbortController();
  let completed = false;
  const real = bash.exec("sleep 0.05; printf done", {signal: controller.signal}).then(result => {
    completed = true; return result;
  });
  try {
    await new Promise(resolve => setImmediate(resolve));
    t.mock.timers.tick(1);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(completed, false);
    t.mock.timers.tick(49);
    assert.equal((await real).stdout, "done");
    const virtual = bash.exec("sleep 60; printf virtual >/virtual");
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(bash.execSync("cat /virtual").stdout, "virtual");
    t.mock.timers.tick(50);
    assert.equal((await virtual).exitCode, 0);
  } finally { controller.abort(); await bash.dispose(); }
});
