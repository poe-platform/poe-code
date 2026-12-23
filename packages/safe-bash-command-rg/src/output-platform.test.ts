import assert from "node:assert/strict";
import test from "node:test";
import { data } from "./output.js";

test("JSON search results encode binary views without a WebAssembly runtime", () => {
  const wasm = globalThis.WebAssembly;
  Reflect.set(globalThis, "WebAssembly", undefined);
  try {
    for (const length of [1, 2, 3, 255, 4095, 4096, 4097, 65535, 65536, 65537, 131077]) {
      const backing = Uint8Array.from({ length: length + 6 }, (_, index) => index * 197 + 11);
      const input = backing.subarray(3, 3 + length);
      input[0] = 255;
      const original = backing.slice();
      assert.deepEqual(data(input), { bytes: Buffer.from(input).toString("base64") });
      assert.deepEqual(backing, original);
    }
    for (const text of ["", "hello", "é😀", "\ufeffhello", "a\0b"]) {
      assert.deepEqual(data(new TextEncoder().encode(text)), { text });
    }
  } finally {
    Reflect.set(globalThis, "WebAssembly", wasm);
  }
});
