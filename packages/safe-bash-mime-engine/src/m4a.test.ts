import assert from "node:assert/strict";
import test from "node:test";
import { classify } from "./classify.js";

// FILE5_45 magic/Magdir/animation: ftyp at offset 4, major brand M4A at 8.
// This is a signature fixture, not a playable audio file.
const bytes = Buffer.from("00000018667479704d3441200000000069736f6d6d703432", "hex");

test("M4A content identifies Apple iTunes audio from its 12-byte signature", () => {
  for (const length of [12, 16, bytes.length]) {
    for (const complete of [false, true]) {
      assert.deepEqual(classify(bytes.subarray(0, length), complete), {
        description: "ISO Media, Apple iTunes ALAC/AAC-LC (.M4A) Audio",
        mime: "audio/x-m4a", encoding: "binary",
      });
    }
  }
});

test("M4A rejects truncated, nonmatching and undersized ftyp headers", () => {
  for (let length = 0; length < 12; length++) {
    assert.notEqual(classify(bytes.subarray(0, length), false).mime, "audio/x-m4a");
  }
  for (const offset of [3, 4, 8, 11]) {
    const invalid = Buffer.from(bytes);
    invalid[offset] = 0;
    assert.equal(classify(invalid, true).mime, "application/octet-stream");
  }
  assert.notEqual(classify(bytes, true, { exclude: new Set(["soft"]) }).mime, "audio/x-m4a");
});
