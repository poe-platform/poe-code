import assert from "node:assert/strict";
import test from "node:test";
import { classify } from "./classify.js";

// Recorded FILE5_45 magic/Magdir/animation: ftyp at 4, qt major brand at 8.
// Signature-only fixture; no filename or playable media is needed.
const bytes = Buffer.from("0000001866747970717420200000000069736f6d6d703432", "hex");

test("QuickTime content is recognized from its 12-byte ftyp signature", () => {
  for (const length of [12, 16, bytes.length]) {
    for (const complete of [false, true]) {
      assert.deepEqual(classify(bytes.subarray(0, length), complete), {
        description: "ISO Media, Apple QuickTime movie",
        mime: "video/quicktime", encoding: "binary",
      });
    }
  }
});

test("QuickTime rejects short, nonmatching and undersized headers", () => {
  for (let length = 0; length < 12; length++) {
    assert.notEqual(classify(bytes.subarray(0, length), false).mime, "video/quicktime");
  }
  for (const offset of [3, 4, 8, 10, 11]) {
    const invalid = Buffer.from(bytes);
    invalid[offset] = 0;
    assert.equal(classify(invalid, true).mime, "application/octet-stream");
  }
  assert.notEqual(classify(bytes, true, { exclude: new Set(["soft"]) }).mime, "video/quicktime");
});
