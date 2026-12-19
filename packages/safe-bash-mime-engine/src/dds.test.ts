import assert from "node:assert/strict";
import test from "node:test";
import { classify } from "./classify.js";

// file 5.45: "DDS " followed by a little-endian 124; no MIME override.
const header = Uint8Array.of(0x44, 0x44, 0x53, 0x20, 124, 0, 0, 0);

test("DDS recognition uses the eight-byte prefix, including nonzero view offsets", () => {
  for (const bytes of [header, Uint8Array.of(0, ...header, 255).subarray(1)]) {
    for (const complete of [false, true]) {
      assert.deepEqual(classify(bytes, complete), {
        description: "Microsoft DirectDraw Surface (DDS)", mime: "application/octet-stream", encoding: "binary",
      });
    }
    assert.notEqual(classify(bytes, false, { exclude: new Set(["soft"]) }).description, "Microsoft DirectDraw Surface (DDS)");
    assert.notEqual(classify(bytes, false, { parameters: { bytes: 7 } }).description, "Microsoft DirectDraw Surface (DDS)");
  }
});

test("DDS recognition rejects truncated, shifted and incorrect headers", () => {
  const invalid = Array.from({ length: header.length }, (_, length) => header.subarray(0, length));
  for (let index = 0; index < header.length; index++) {
    const bytes = header.slice();
    bytes[index] = bytes[index]! ^ 1;
    invalid.push(bytes);
  }
  invalid.push(Uint8Array.of(0, ...header), Uint8Array.of(0x44, 0x44, 0x53, 0x20, 0, 0, 0, 124));
  for (const bytes of invalid) assert.notEqual(classify(bytes, false).description, "Microsoft DirectDraw Surface (DDS)");
});
