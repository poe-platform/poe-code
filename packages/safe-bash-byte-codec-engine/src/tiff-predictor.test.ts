import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {test} from "node:test";
import {crc32} from "node:zlib";
import {unfilterTiffRows} from "./tiff-predictor.js";

for (const line of readFileSync(new URL("../tests/fixtures/tiff-predictors.txt", import.meta.url), "utf8").trim().split("\n").filter(line => !line.startsWith("#"))) {
  test(`TIFF predictor: ${line}`, () => {
    const [colors, bits, columns, checksum] = line.split(" ").map(Number) as [number, number, number, number];
    const row = Uint8Array.from({length: Math.ceil(colors * columns * bits / 8)}, (_, i) => i * 197 + 11);
    unfilterTiffRows(row, colors, bits, columns);
    assert.equal(crc32(row), checksum);
  });
}

test("rejects unsupported and unsafe TIFF sample layouts before Wasm conversion", () => {
  for (const value of [0, -1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) assert.throws(() => unfilterTiffRows(new Uint8Array(), value, 8, 1), RangeError);
  for (const bits of [0, 3, 7, 32, NaN]) assert.throws(() => unfilterTiffRows(new Uint8Array(), 1, bits, 1), RangeError);
  for (const count of [0, -1, 0.5, NaN, Number.MAX_SAFE_INTEGER]) assert.throws(() => unfilterTiffRows(new Uint8Array(), 1, 16, count), RangeError);
  assert.throws(() => unfilterTiffRows(new Uint8Array(1), 1, 16, 1), RangeError);
  assert.throws(() => unfilterTiffRows([] as unknown as Uint8Array, 1, 8, 1), TypeError);
  unfilterTiffRows(new Uint8Array(), 1, 1, 1);
});

for (const [depth, columns, encoded, decoded] of [
  [4, 3, [0x12, 0x3f], [0x13, 0x60]],
  [8, 2, [255, 2], [255, 1]],
  [16, 3, [255, 255, 0, 2, 255, 255], [255, 255, 0, 1, 0, 0]]
] as const) {
  test(`batches ${depth}-bit rows across transfers without carrying between rows`, () => {
    const bytes = Uint8Array.from({length: encoded.length * 40001}, (_, i) => encoded[i % encoded.length]!);
    const expected = Uint8Array.from({length: bytes.length}, (_, i) => decoded[i % decoded.length]!);
    unfilterTiffRows(bytes, 1, depth, columns);
    assert.equal(crc32(bytes), crc32(expected));
  });
}
