import assert from "node:assert/strict";
import test from "node:test";
import { classify } from "./classify.js";
import { acceptsMimeType, sniffMimeType } from "./index.js";

// FILE5_45 magic/Magdir/animation maps the major brand at offset 8.
// These ftyp boxes qualify signature recognition, not image decoding.
const header = Buffer.from("000000186674797068656963000000006d69663168656963", "hex");

for (const [major, compatible, mime] of [
  ["msf1", "msf1", "image/heif-sequence"],
  ["hevc", "hevcmsf1", "image/heic-sequence"],
  ["hevx", "hevxmsf1", "image/heic-sequence"],
  ["hevc", "hevc", "image/heic-sequence"],
  ["hevx", "hevx", "image/heic-sequence"],
  ["hevm", "msf1", "image/heif-sequence"],
  ["hevs", "msf1", "image/heif-sequence"],
  ["avcs", "msf1", "image/heif-sequence"],
  ["mif1", "mif1", "image/heif"],
  ["heic", "heicmif1", "image/heic"],
  ["heix", "heixmif1", "image/heic"],
] as const) {
  test(`public MIME sniffing preserves ${major}/${compatible} for prefixes and complete headers`, () => {
    const bytes = Buffer.from(`\0\0\0\0ftyp${major}\0\0\0\0${compatible}`);
    bytes.writeUInt32BE(bytes.length);
    for (const length of [16, bytes.length]) {
      for (const path of ["upload", "wrong.txt"]) {
        const sniffed = sniffMimeType(path, bytes.subarray(0, length));
        assert.equal(sniffed, mime);
        assert.equal(acceptsMimeType([mime], sniffed), true);
        if (mime.endsWith("-sequence")) {
          assert.equal(acceptsMimeType([mime.replace("-sequence", "")], sniffed), false);
        }
      }
    }
  });
}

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
