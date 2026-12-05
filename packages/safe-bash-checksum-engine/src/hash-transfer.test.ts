import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import test from "node:test";
import {RustHash} from "./hash.js";

test("Rust hashing limits transfer views to the bytes supplied by the caller", () => {
  const Native = Uint8Array;
  for (const length of [0, 1, 4096, 65536, 65537]) {
    const input = Native.from({length}, (_, i) => i * 37 + 11);
    const hash = new RustHash("sha256");
    let largest = 0;
    try {
      globalThis.Uint8Array = new Proxy(Native, {construct(target, args) {
        const bytes = Reflect.construct(target, args) as Uint8Array;
        largest = Math.max(largest, bytes.length);
        return bytes;
      }});
      hash.update(input);
      assert.ok(largest <= Math.min(length, 65536), `input ${length} created a ${largest}-byte transfer view`);
      globalThis.Uint8Array = Native;
      assert.equal(Buffer.from(hash.digest()).toString("hex"), createHash("sha256").update(input).digest("hex"));
    } finally {globalThis.Uint8Array = Native; hash.destroy();}
  }
});
