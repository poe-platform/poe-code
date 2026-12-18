import assert from "node:assert/strict";
import { test } from "node:test";
import { RustWasmBash } from "./index.js";

test("async stdin fallback applies native input limits without JSPI", async t => {
  const descriptors = Object.getOwnPropertyDescriptors(WebAssembly);
  for (const key of ["Suspending", "promising"]) {
    Object.defineProperty(WebAssembly, key, {configurable: true, value: undefined});
  }
  t.after(() => {
    for (const key of ["Suspending", "promising"]) {
      if (descriptors[key]) Object.defineProperty(WebAssembly, key, descriptors[key]);
      else delete WebAssembly[key];
    }
  });

  for (const [name, inherited, override, chunks, accepted, pulls] of [
    ["per-call cap", undefined, 4, 3, false, 2],
    ["constructor cap", 4, undefined, 3, false, 2],
    ["lower override", 8, 4, 3, false, 2],
    ["higher override", 4, 8, 2, true, 3],
    ["unsigned Wasm cap", 0x80000000, undefined, 1, true, 2],
    ["exact boundary", 4, undefined, 1, true, 2],
    ["zero cap", 0, undefined, 1, false, 1],
    ["empty input at zero cap", 0, undefined, 0, true, 1],
  ]) {
    await t.test(name, async () => {
      const bash = new RustWasmBash({forceNative: true, limits: {maxInputBytes: inherited}});
      let reads = 0, returns = 0;
      const stdin = {[Symbol.asyncIterator]() { return this; },
        async next() {
          reads++;
          return reads <= chunks ? {value: Uint8Array.of(97, 98, 99, 100), done: false} : {done: true};
        },
        async return() { returns++; return {done: true}; },
      };
      try {
        const run = bash.exec("cat", {stdin, limits: {maxInputBytes: override}});
        if (accepted) {
          const result = await run;
          assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "abcd".repeat(chunks), ""]);
        } else {
          await assert.rejects(run, {name: "ShellLimitError", limit: "maxInputBytes"});
        }
        assert.deepEqual([reads, returns], [pulls, accepted ? 0 : 1]);
        assert.equal((await bash.exec("echo usable")).stdout, "usable\n");
        if (inherited === 4 && override === 8) {
          await assert.rejects(bash.exec("cat", {stdin: {[Symbol.asyncIterator]: async function* () {
            yield new Uint8Array(5);
          }}}), {name: "ShellLimitError", limit: "maxInputBytes"});
        }
      } finally { await bash.dispose(); }
    });
  }

  await t.test("default allowance bounds collection before the command starts", async () => {
    const bash = new RustWasmBash({forceNative: true});
    const chunk = new Uint8Array(1024 * 1024);
    let reads = 0, returns = 0;
    const stdin = {[Symbol.asyncIterator]() { return this; },
      async next() { return ++reads <= 18 ? {value: chunk, done: false} : {done: true}; },
      async return() { returns++; return {done: true}; },
    };
    try {
      await assert.rejects(bash.exec("true", {stdin}), {name: "ShellLimitError", limit: "maxInputBytes"});
      assert.deepEqual([reads, returns], [17, 1]);
    } finally { await bash.dispose(); }
  });

  await t.test("copies a reused producer buffer at the boundary", async () => {
    const bash = new RustWasmBash({forceNative: true, limits: {maxInputBytes: 3}});
    const stdin = {async *[Symbol.asyncIterator]() {
      const bytes = new Uint8Array(2);
      for (const byte of [0, 128, 255]) {
        bytes[1] = byte;
        yield bytes.subarray(1);
      }
    }};
    try {
      assert.deepEqual((await bash.exec("cat", {stdin})).stdoutBytes, Uint8Array.of(0, 128, 255));
    } finally { await bash.dispose(); }
  });

  await t.test("abort closes a pending read once without waiting for it", async () => {
    const bash = new RustWasmBash({forceNative: true, limits: {maxInputBytes: 4}});
    const controller = new AbortController(), entered = Promise.withResolvers(), pending = Promise.withResolvers();
    let reads = 0, returns = 0, settled = false;
    const reason = new Error("cancel input");
    const stdin = {[Symbol.asyncIterator]() { return this; },
      next() {
        if (++reads === 1) return Promise.resolve({value: Uint8Array.of(1), done: false});
        entered.resolve();
        return pending.promise;
      },
      async return() { returns++; throw new Error("cleanup failed"); },
    };
    const run = assert.rejects(bash.exec("cat", {stdin, signal: controller.signal}), error => error === reason)
      .then(() => { settled = true; });
    try {
      await entered.promise;
      controller.abort(reason);
      await new Promise(resolve => setImmediate(resolve));
      assert.deepEqual([settled, reads, returns], [true, 2, 1]);
    } finally {
      pending.resolve({value: Uint8Array.of(2), done: false});
      await run;
      await new Promise(resolve => setImmediate(resolve));
      await bash.dispose();
    }
    assert.deepEqual([reads, returns], [2, 1]);
  });
});
