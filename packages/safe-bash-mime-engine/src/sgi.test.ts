import assert from "node:assert/strict";
import test from "node:test";
import { classify } from "./classify.js";

// file 5.45 recognizes big-endian 474; its SGI rule declares no MIME type.
const header = Uint8Array.of(0x01, 0xda, 0, 1, 0, 3, 0, 16, 0, 12, 0, 3);

test("SGI recognition needs only its big-endian two-byte signature", () => {
  const padded = Uint8Array.of(0, ...header);
  for (const bytes of [header, header.subarray(0, 2), padded.subarray(1)]) {
    for (const complete of [false, true]) {
      assert.deepEqual(classify(bytes, complete), {
        description: "SGI image data", mime: "application/octet-stream", encoding: "binary",
      });
    }
    assert.notEqual(classify(bytes, false, { exclude: new Set(["soft"]) }).description, "SGI image data");
    assert.notEqual(classify(bytes, false, { parameters: { bytes: 1 } }).description, "SGI image data");
  }
});

test("SGI recognition rejects partial, reversed, shifted and incorrect signatures", () => {
  for (const bytes of [new Uint8Array(), header.subarray(0, 1), Uint8Array.of(0xda, 1),
    Uint8Array.of(0, ...header), Uint8Array.of(1, 0xdb), Uint8Array.of(0, 0xda)]) {
    assert.notEqual(classify(bytes, false).description, "SGI image data");
  }
});
