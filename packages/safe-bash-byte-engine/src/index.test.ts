import assert from "node:assert/strict";
import { test } from "node:test";
import { base64Text, bytesFrom, compareBytes, concatBytes, equalBytes, latin1Text, utf8ByteLength } from "./index.js";
test("portable byte operations preserve Unicode and raw bytes", () => { for (const text of ["plain", "é", "😀", "\ud800", "a\udc00b"]) assert.equal(utf8ByteLength(text), new TextEncoder().encode(text).length); const bytes = bytesFrom([0, 128, 255]); const copy = bytesFrom(bytes); bytes[0] = 1; assert.equal(copy[0], 0); assert.equal(latin1Text(copy), "\0\x80ÿ"); assert.ok(equalBytes(concatBytes([copy.subarray(0, 1), copy.subarray(1)]), copy)); assert.equal(compareBytes(copy, bytes), -1); });

test("portable encodings preserve UTF-16 code units", () => { assert.deepEqual([...bytesFrom("A😀", "utf16le")], [65, 0, 61, 216, 0, 222]); assert.deepEqual([...bytesFrom("A😀", "latin1")], [65, 61, 0]); });

test("Base64 preserves binary JSON bytes, padding and subarray boundaries", () => {
 for (const length of [0, 1, 2, 3, 255, 65535, 65536, 65537, 131077]) {
  const bytes = Uint8Array.from({ length: length + 2 }, (_, i) => i * 197 + 11);
  const input = bytes.subarray(1, -1);
  assert.equal(base64Text(input), Buffer.from(input).toString("base64"));
 }
});


test("Latin-1 decoding preserves all byte values across blocks and partial views", () => {
  const bytes = Uint8Array.from({ length: 65545 }, (_, index) => index * 131 + 17);
  const original = bytes.slice();
  for (const length of [0, 1, 256, 4095, 4096, 4097, 65535, 65536, 65537]) {
    const view = bytes.subarray(3, 3 + length);
    assert.equal(latin1Text(view), Buffer.from(view).toString("latin1"));
  }
  assert.deepEqual(bytes, original);
});

test("concatBytes respects view boundaries, truncation and padding", () => {
 const part = Uint8Array.of(0, 1, 2, 3).subarray(1, 3);
 const parts = [part, new Uint8Array(), part];
 assert.deepEqual([...concatBytes(parts, 0)], []);
 assert.deepEqual([...concatBytes(parts, 3)], [1, 2, 1]);
 assert.deepEqual([...concatBytes(parts, 5)], [1, 2, 1, 2, 0]);
});
