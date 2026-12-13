import assert from "node:assert/strict";
import test from "node:test";
import { loadWasm } from "./module.js";
import type { Exports } from "./runtime.js";

test("loads embedded Wasm without materializing the binary string's iterator", () => {
  const iterator = String.prototype[Symbol.iterator];
  let module: WebAssembly.Module;
  String.prototype[Symbol.iterator] = function () {
    throw new Error("Wasm decoding must not collect one array entry per byte");
  };
  try { module = loadWasm(); }
  finally { String.prototype[Symbol.iterator] = iterator; }
  assert.ok(module instanceof WebAssembly.Module);
  assert.equal(loadWasm(), module);
  const wasm = new WebAssembly.Instance(module).exports as unknown as Exports;
  const input = new TextEncoder().encode("123456789");
  new Uint8Array(wasm.memory.buffer, wasm.checksum_buffer(), input.length).set(input);
  assert.equal(wasm.checksum_crc32(input.length, 0) >>> 0, 0xcbf43926);
});
