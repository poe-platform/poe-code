import assert from "node:assert/strict";
import test from "node:test";
import { classify } from "./classify.js";

// Signature-only ftyp boxes: FILE5_45 magic/Magdir/animation uses the major brand.
const header = Buffer.from("00000018667479706176696600000000617669666d696631", "hex");

for (const brand of ["avif", "avis"]) {
  test(`${brand} identifies AVIF in complete files and bounded prefixes`, () => {
    const bytes = Buffer.from(header);
    bytes.write(brand, 8);
    for (const length of [16, bytes.length]) {
      for (const complete of [false, true]) {
        assert.deepEqual(classify(bytes.subarray(0, length), complete), {
          description: `ISO Media, AVIF Image${brand === "avis" ? " Sequence" : ""}`,
          mime: "image/avif", encoding: "binary",
        });
      }
    }
  });
}

test("AVIF preserves header bounds, major-brand matching and soft-magic controls", () => {
  for (let length = 0; length < 16; length++) {
    assert.notEqual(classify(header.subarray(0, length), true).mime, "image/avif");
  }
  const wrongType = Buffer.from(header);
  wrongType.write("free", 4);
  const tooSmall = Buffer.from(header);
  tooSmall.writeUInt32BE(15, 0);
  for (const bytes of [wrongType, tooSmall]) {
    assert.equal(classify(bytes, true).mime, "application/octet-stream");
  }
  for (const [brand, mime] of [
    ["mif3", "application/octet-stream"], ["zzzz", "application/octet-stream"],
    ["mif1", "image/heif"], ["heic", "image/heic"], ["mp42", "video/mp4"],
  ] as const) {
    const bytes = Buffer.from(header);
    bytes.write(brand, 8);
    assert.equal(classify(bytes, true).mime, mime, brand);
  }
  assert.equal(classify(header, true, { parameters: { bytes: 15 } }).mime, "application/octet-stream");
  assert.equal(classify(header, true, { exclude: new Set(["soft"]) }).mime, "application/octet-stream");
});
