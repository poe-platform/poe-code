import assert from "node:assert/strict";
import test from "node:test";
import { classify } from "./classify.js";
import { sniffMimeType } from "./index.js";

// Recorded file 5.45 output for the 16 x 12 RGB PCX fixture.
const bytes = Buffer.from(
  "0a050108000000000f000b0000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000" +
  "00031000010000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000" +
  "c8d7c806c81ec8dcc819c82dc8d7c806c81ec8dcc819c82dc8d7c806c81ec8dcc819c82dc8d7c806c81ec8dcc819c82dc8d7c806c81ec8dcc819c82dc8d7c806" +
  "c81ec8dcc819c82dc81ec8f7c832c8dcc8bec819c81ec8f7c832c8dcc8bec819c81ec8f7c832c8dcc8bec819c81ec8f7c832c8dcc8bec819c81ec8f7c832c8dc" +
  "c8bec819c81ec8f7c832c8dcc8bec819",
  "hex",
);
const description = "PCX ver. 3.0 image data bounding box [0, 0] - [15, 11], 3 planes each of 8-bit colour, RLE compressed";

test("PCX identifies extensionless bytes from the bounded header", () => {
  for (const sample of [bytes, bytes.subarray(0, 69)]) {
    assert.deepEqual(classify(sample, false), { description, mime: "image/x-pcx", encoding: "binary" });
    assert.equal(sniffMimeType("/sample", sample), "image/x-pcx");
  }
});

test("PCX checks version, compression and depth without inferring from a suffix", () => {
  for (const version of [0, 2, 3, 4, 5]) {
    for (const compression of [0, 1]) {
      assert.equal(classify(Uint8Array.of(10, version, compression, 8), false).mime, "image/x-pcx");
    }
  }
  for (const [offset, value] of [[0, 11], [1, 1], [1, 6], [1, 8], [2, 2], [3, 0]] as const) {
    const invalid = Buffer.from(bytes);
    invalid[offset] = value;
    assert.notEqual(classify(invalid, true).mime, "image/x-pcx");
  }
  for (const length of [0, 1, 2, 3]) assert.notEqual(classify(bytes.subarray(0, length), false).mime, "image/x-pcx");
  assert.equal(classify(bytes, false, { parameters: { bytes: 4 } }).mime, "image/x-pcx");
  assert.notEqual(classify(bytes, false, { parameters: { bytes: 3 } }).mime, "image/x-pcx");
  assert.notEqual(classify(bytes, true, { exclude: new Set(["soft"]) }).mime, "image/x-pcx");
  assert.equal(sniffMimeType("/sample.pcx", Buffer.from("ordinary text\n")), "text/plain");
});
