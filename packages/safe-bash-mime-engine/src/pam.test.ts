import assert from "node:assert/strict";
import test from "node:test";
import { classify } from "./classify.js";
import { sniffMimeType } from "./index.js";

// Recorded file 5.45 output for the 16 x 12 RGB PAM fixture.
const bytes = Buffer.concat([
  Buffer.from("P7\nWIDTH 16\nHEIGHT 12\nDEPTH 3\nMAXVAL 255\nTUPLTYPE RGB\nENDHDR\n"),
  Buffer.from(("d71e19".repeat(8) + "06dc2d".repeat(8)).repeat(6)
    + ("1e32be".repeat(8) + "f7dc19".repeat(8)).repeat(6), "hex"),
]);

test("PAM identifies extensionless bytes and reports dimensions without decoding pixels", () => {
  for (const sample of [bytes, bytes.subarray(0, 22)]) {
    assert.deepEqual(classify(sample, false), {
      description: "Netpbm PAM image file, size = 16 x 12",
      mime: "image/x-portable-arbitrarymap",
      encoding: "binary",
    });
    assert.equal(sniffMimeType("/sample", sample), "image/x-portable-arbitrarymap");
  }
});

test("PAM searches only the bounded header and honors byte and soft-magic limits", () => {
  const inside = Buffer.from("P7\n" + "#".repeat(240) + "\nWIDTH 16\n");
  const outside = Buffer.from("P7\n" + "#".repeat(256) + "\nWIDTH 16\n");
  assert.equal(classify(inside, false).mime, "image/x-portable-arbitrarymap");
  for (const sample of [outside, Buffer.from("P7\nHEIGHT 12\n"), Buffer.from("P7xWIDTH 16\n"), Buffer.from("ordinary text\n")]) {
    assert.equal(sniffMimeType("/sample.pam", sample), "text/plain");
  }
  assert.equal(classify(bytes, false, { parameters: { bytes: 7 } }).mime, "text/plain");
  assert.equal(classify(bytes, false, { parameters: { bytes: 8 } }).mime, "image/x-portable-arbitrarymap");
  assert.notEqual(classify(bytes, true, { exclude: new Set(["soft"]) }).mime, "image/x-portable-arbitrarymap");
});
