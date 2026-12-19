import assert from "node:assert/strict";
import test from "node:test";
import { classify } from "./classify.js";
import { sniffMimeType } from "./index.js";

// OpenEXR's little-endian 20000630 signature, from file 5.45's images magic.
const header = Uint8Array.of(0x76, 0x2f, 0x31, 0x01);

test("OpenEXR recognition needs only its four-byte signature", () => {
  const padded = Uint8Array.of(0, ...header);
  for (const bytes of [header, padded.subarray(1)]) {
    for (const complete of [false, true]) {
      assert.deepEqual(classify(bytes, complete), {
        description: "OpenEXR image data", mime: "image/x-exr", encoding: "binary",
      });
    }
    assert.equal(sniffMimeType("/sample", bytes), "image/x-exr");
    assert.notEqual(classify(bytes, false, { exclude: new Set(["soft"]) }).mime, "image/x-exr");
    assert.notEqual(classify(bytes, false, { parameters: { bytes: 3 } }).mime, "image/x-exr");
  }
});

test("OpenEXR recognition rejects partial, shifted and incorrect signatures", () => {
  for (let size = 0; size < header.length; size++) {
    assert.notEqual(classify(header.subarray(0, size), false).mime, "image/x-exr");
  }
  for (let index = 0; index < header.length; index++) {
    const bytes = header.slice();
    bytes[index] = bytes[index]! ^ 1;
    assert.notEqual(classify(bytes, true).mime, "image/x-exr");
  }
  assert.notEqual(classify(Uint8Array.of(0, ...header), true).mime, "image/x-exr");
  assert.equal(sniffMimeType("/sample.exr", new TextEncoder().encode("ordinary text\n")), "text/plain");
});
