import assert from "node:assert/strict";
import test from "node:test";
import {CodecFormat, RustByteCodec, decodeBase64} from "./index.js";

test("Rust Base64 text decoding matches standard and URL alphabets across transfer sizes", () => {
  for (const length of [0, 1, 2, 3, 127, 49151, 49152, 49153, 65537, 131073]) {
    const bytes = Buffer.from(Uint8Array.from({length}, (_, i) => i * 197 + 11));
    for (const encoding of ["base64", "base64url"] as const) {
      assert.deepEqual(decodeBase64(bytes.toString(encoding)), new Uint8Array(bytes));
    }
  }
});

test("Rust Base64 text decoding preserves permissive key and signature input handling", () => {
  for (const [input, hex] of [
    ["Zg", "66"], ["Zh==", "66"], ["Zm9=", "666f"],
    ["Zg==Zm8=", "66666f"], ["Zg=AZm8=", "66666f"],
    ["=m9v", ""], ["Z=9vZm8=", ""], ["Zm9v====Zm8=", "666f6f"],
    ["Zm9vZ", "666f6f"], ["/_8=", "ffff"],
    ["A😊QI D!BA\r\n", "01020304"], [" \t\r\n!!", ""],
  ]) assert.equal(Buffer.from(decodeBase64(input!)).toString("hex"), hex, input);
  assert.throws(() => decodeBase64(null as unknown as string), TypeError);
  assert.throws(() => new RustByteCodec(CodecFormat.Base64Permissive, 0, true), /encoding parameters/);
});

test("Rust Base64 decoding accepts encoded byte views without changing padding rules", () => {
  for (const input of ["", "A", "Zg", "Zg==Zm8=", "-_8=", "\xffZg\0", "A".repeat(131077)]) {
    const backing = Buffer.from(`!${input}?`, "latin1");
    const before = Buffer.from(backing);
    const bytes = backing.subarray(1, -1);
    assert.deepEqual(decodeBase64(bytes), decodeBase64(input));
    assert.deepEqual(backing, before);
  }
});
