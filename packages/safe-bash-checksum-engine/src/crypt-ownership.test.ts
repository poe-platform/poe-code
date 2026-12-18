import assert from "node:assert/strict";
import test from "node:test";
import {loadWasm} from "#checksum-wasm";
import {cryptPassword} from "./crypt.js";
import type {Exports} from "./runtime.js";

test("crypt input ownership survives rejected copies, completion and cancellation", async t => {
  const native = new WebAssembly.Instance(loadWasm()).exports as unknown as Exports;
  const allocations = new Map<number, number>();
  const states = new Set<number>();
  const released: Uint8Array[] = [];
  let acquired = 0, transferred = 0, destroyed = 0;
  const wasm = {
    ...native,
    crypt_allocate(length: number) {
      const pointer = native.crypt_allocate(length);
      assert.ok(!allocations.has(pointer));
      allocations.set(pointer, length);
      acquired++;
      return pointer;
    },
    crypt_release(pointer: number, length: number) {
      assert.equal(allocations.get(pointer), length);
      released.push(new Uint8Array(native.memory.buffer, pointer, length).slice());
      native.crypt_release(pointer, length);
      assert.deepEqual(new Uint8Array(native.memory.buffer, pointer, length), new Uint8Array(length));
      allocations.delete(pointer);
    },
    crypt_create(pointer: number, length: number, passwordLength: number, mode: number) {
      assert.equal(allocations.get(pointer), length);
      allocations.delete(pointer);
      transferred++;
      const state = native.crypt_create(pointer, length, passwordLength, mode);
      assert.ok(!states.has(state));
      states.add(state);
      return state;
    },
    crypt_destroy(state: number) {
      assert.ok(states.delete(state), "only destroy a live state once");
      destroyed++;
      native.crypt_destroy(state);
    },
  };
  t.mock.method(WebAssembly, "Instance", new Proxy(WebAssembly.Instance, {
    construct() { return {exports: wasm}; },
  }));
  // Clean up even when the regression fails against a leaking implementation.
  t.after(() => {
    for (const [pointer, length] of allocations) native.crypt_release(pointer, length);
    for (const state of states) native.crypt_destroy(state);
  });

  for (const detachedInput of ["salt", "password"] as const) {
    await t.test(`detached ${detachedInput} leaves no live input bytes`, async () => {
      for (let attempt = 0; attempt < 4; attempt++) {
        const password = new Uint8Array(1024).fill(7), salt = new Uint8Array([1]);
        const detached = detachedInput === "salt" ? salt : password;
        structuredClone(detached, {transfer: [detached.buffer]});
        const previous = released.length;
        await assert.rejects(cryptPassword("1", password, salt, 1, new AbortController().signal), TypeError);
        assert.equal(released.length, previous + 1);
        assert.deepEqual(released.at(-1), detachedInput === "salt" ? password : new Uint8Array(salt.length));
        assert.equal(allocations.size, 0);
        assert.equal([...allocations.values()].reduce((sum, length) => sum + length, 0), 0);
        assert.equal(transferred, 0);
        assert.equal(destroyed, 0);
        assert.equal(acquired, released.length);
      }
    });
  }

  await t.test("pre-aborted work preserves its reason and allocates nothing", async () => {
    const controller = new AbortController(), reason = new Error("already cancelled");
    controller.abort(reason);
    const previous = acquired;
    await assert.rejects(cryptPassword("1", new Uint8Array([7]), new Uint8Array([1]), 1, controller.signal), error => error === reason);
    assert.equal(acquired, previous);
  });

  await t.test("ordinary input and cancellation transfer ownership exactly once", async () => {
    const password = new TextEncoder().encode("password"), salt = new TextEncoder().encode("salt");
    assert.equal(await cryptPassword("1", password, salt, 1000, new AbortController().signal), "qJH7.N4xYta3aEG/dfqo/0");
    assert.equal(transferred, 1);
    assert.equal(destroyed, 1);
    const controller = new AbortController(), reason = new Error("cancel password hash");
    const pending = cryptPassword("6", password, salt, 1000, controller.signal);
    controller.abort(reason);
    await assert.rejects(pending, error => error === reason);
    assert.equal(transferred, 2);
    assert.equal(destroyed, 2);
    assert.equal(acquired, released.length + transferred);
    assert.equal(allocations.size, 0);
    assert.equal(states.size, 0);
    assert.equal(new TextDecoder().decode(password), "password");
    assert.equal(new TextDecoder().decode(salt), "salt");
  });
});
