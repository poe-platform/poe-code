import assert from "node:assert/strict";
import test from "node:test";
import { classify } from "./classify.js";

// FILE5_45: big-endian 0x59a66a95 identifies Sun raster; no MIME override.
// 16 x 12, 24-bit RGB, 576 payload bytes, no colormap.
const header = Uint8Array.of(0x59, 0xa6, 0x6a, 0x95, 0, 0, 0, 16, 0, 0, 0, 12,
  0, 0, 0, 24, 0, 0, 2, 64, 0, 0, 0, 3, 0, 0, 0, 0, 0, 0, 0, 0);

test("Sun raster recognition uses its four-byte signature without requiring pixels", () => {
  for (const bytes of [header, header.subarray(0, 4), Uint8Array.of(0, ...header).subarray(1)]) {
    for (const complete of [false, true]) {
      assert.deepEqual(classify(bytes, complete), {
        description: "Sun raster image data", mime: "application/octet-stream", encoding: "binary",
      });
    }
    assert.notEqual(classify(bytes, false, { exclude: new Set(["soft"]) }).description, "Sun raster image data");
    assert.notEqual(classify(bytes, false, { parameters: { bytes: 3 } }).description, "Sun raster image data");
  }
});

test("Sun raster recognition rejects partial, shifted, reversed and neighboring signatures", () => {
  const invalid = Array.from({ length: 4 }, (_, length) => header.subarray(0, length));
  for (let index = 0; index < 4; index++) {
    const bytes = header.slice();
    bytes[index] = bytes[index]! ^ 1;
    invalid.push(bytes);
  }
  invalid.push(Uint8Array.of(0, ...header), Uint8Array.of(0x95, 0x6a, 0xa6, 0x59));
  for (const bytes of invalid) assert.notEqual(classify(bytes, false).description, "Sun raster image data");
});
