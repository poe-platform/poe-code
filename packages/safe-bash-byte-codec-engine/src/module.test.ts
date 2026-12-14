import assert from "node:assert/strict";
import test from "node:test";
import {loadWasm} from "./module.js";
import type {Exports} from "./runtime.js";

test("loads the embedded codec without collecting the binary string's iterator", () => {
  const iterator = String.prototype[Symbol.iterator];
  let module: WebAssembly.Module;
  String.prototype[Symbol.iterator] = function () {
    throw new Error("Wasm decoding must not allocate an array entry per byte");
  };
  try { module = loadWasm(); }
  finally { String.prototype[Symbol.iterator] = iterator; }
  assert.ok(module instanceof WebAssembly.Module);
  assert.equal(loadWasm(), module);
  const wasm = new WebAssembly.Instance(module).exports as unknown as Exports;
  const input = Uint8Array.of(65, 65, 65);
  new Uint8Array(wasm.memory.buffer, wasm.lzw_input(), input.length).set(input);
  assert.equal(wasm.packbits_encode(input.length, true, false), input.length);
  assert.deepEqual(new Uint8Array(wasm.memory.buffer, wasm.codec_decode_output(), wasm.packbits_written()), Uint8Array.of(254, 65));
});
