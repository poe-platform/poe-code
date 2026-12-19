import assert from "node:assert/strict";
import test from "node:test";
import { classify } from "./classify.js";

// FILE5_45 magic/Magdir/animation maps the major brand at offset 8.
// These ftyp boxes qualify signature recognition, not image decoding.
const header = Buffer.from("000000186674797068656963000000006d69663168656963", "hex");

for (const [mime, brands] of [
  ["image/heif", ["mif1", "heim", "heis", "avic"]],
  ["image/heif-sequence", ["msf1", "hevm", "hevs", "avcs"]],
  ["image/heic", ["heic", "heix"]],
  ["image/heic-sequence", ["hevc", "hevx"]],
] as const) {
  test(`HEIF major brands select ${mime} in complete files and prefixes`, () => {
    for (const brand of brands) {
      const bytes = Buffer.from(header);
      bytes.write(brand, 8);
      for (const length of [16, bytes.length]) {
        for (const complete of [false, true]) {
          assert.deepEqual(classify(bytes.subarray(0, length), complete), {
            description: `ISO Media, HEIF Image${mime.endsWith("-sequence") ? " Sequence" : ""}`,
            mime, encoding: "binary",
          }, brand);
        }
      }
    }
  });
}

test("HEIF keeps the existing ftyp header bounds and soft-magic controls", () => {
  for (let length = 0; length < 16; length++) {
    assert.notEqual(classify(header.subarray(0, length), true).mime, "image/heic");
  }
  const wrongType = Buffer.from(header);
  wrongType.write("free", 4);
  const tooSmall = Buffer.from(header);
  tooSmall.writeUInt32BE(15, 0);
  const compatibleOnly = Buffer.from(header);
  compatibleOnly.write("zzzz", 8);
  for (const bytes of [wrongType, tooSmall, compatibleOnly]) {
    assert.equal(classify(bytes, true).mime, "application/octet-stream");
  }
  for (const brand of ["isom", "mp41", "mp42"]) {
    const bytes = Buffer.from(header);
    bytes.write(brand, 8);
    assert.equal(classify(bytes, true).mime, "video/mp4");
  }
  assert.notEqual(classify(header, true, { parameters: { bytes: 15 } }).mime, "image/heic");
  assert.notEqual(classify(header, true, { exclude: new Set(["soft"]) }).mime, "image/heic");
});
