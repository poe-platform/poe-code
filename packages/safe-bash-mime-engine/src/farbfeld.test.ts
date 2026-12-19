import assert from "node:assert/strict";
import test from "node:test";
import { classify } from "./classify.js";
import { sniffMimeType } from "./index.js";

// file 5.45's farbfeld rule uses unsigned big-endian dimensions and declares no MIME.
const header = Buffer.from("6661726266656c64000000100000000c", "hex");

test("farbfeld identifies extensionless content from its bounded header", () => {
  const padded = Buffer.concat([Buffer.of(0), header]);
  for (const bytes of [header, padded.subarray(1)]) {
    assert.deepEqual(classify(bytes, false), {
      description: "farbfeld image data, 16x12", mime: "application/octet-stream", encoding: "binary",
    });
  }
  const large = Buffer.concat([header.subarray(0, 8), Buffer.from("80000001ffffffff", "hex")]);
  assert.equal(classify(large, false).description, "farbfeld image data, 2147483649x4294967295");
});

test("farbfeld reads only dimensions present within the sniff limit", () => {
  for (const [length, description] of [
    [8, "farbfeld image data,"], [11, "farbfeld image data,"],
    [12, "farbfeld image data, 16x"], [15, "farbfeld image data, 16x"],
    [16, "farbfeld image data, 16x12"],
  ] as const) {
    assert.equal(classify(header.subarray(0, length), false).description, description);
    assert.equal(classify(header, false, { parameters: { bytes: length } }).description, description);
  }
  for (let length = 0; length < 8; length++) {
    assert.ok(!classify(header.subarray(0, length), false).description.startsWith("farbfeld"));
  }
});

test("farbfeld requires the signature at offset zero and respects exclusions", () => {
  for (const bytes of [Buffer.concat([Buffer.of(0), header]), Buffer.from("farbfelD\0\0\0\x10\0\0\0\x0c")]) {
    assert.ok(!classify(bytes, true).description.startsWith("farbfeld"));
  }
  assert.ok(!classify(header, false, { exclude: new Set(["soft"]) }).description.startsWith("farbfeld"));
  const text = Buffer.from("ordinary text\n");
  assert.equal(classify(text, true).description, "ASCII text");
  assert.equal(sniffMimeType("/sample.farbfeld", text), "text/plain");
});
