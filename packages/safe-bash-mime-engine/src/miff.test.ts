import assert from "node:assert/strict";
import test from "node:test";
import { classify } from "./classify.js";
import { sniffMimeType } from "./index.js";

// FILE5_45 images: search/256/bc id=imagemagick, followed by ubyte&0xD5 == 0.
const header = Buffer.from("id=ImageMagick version=1.0\nclass=DirectClass colors=0 matte=False\ncolumns=1 rows=1 depth=8\n\f\n:\x1a\0\0\0");

test("MIFF recognizes case-insensitive identifiers within the bounded header", () => {
  for (const bytes of [header, Buffer.concat([Buffer.of(255), header]).subarray(1),
    Buffer.from("{comment}\nID=IMAGEMAGICK\n"), Buffer.from("id=imagemagick "),
    Buffer.from(" ".repeat(255) + "id=ImageMagick\n")]) {
    assert.deepEqual(classify(bytes, false), {
      description: "MIFF image data", mime: "image/x-miff", encoding: "binary",
    });
    assert.equal(sniffMimeType("/sample", bytes), "image/x-miff");
  }
});

test("MIFF requires the reference delimiter mask after the first identifier", () => {
  for (const delimiter of [0, 2, 8, 10, 32, 34, 40, 42]) {
    assert.equal(classify(Buffer.concat([Buffer.from("id=ImageMagick"), Buffer.of(delimiter)]), false).mime, "image/x-miff");
  }
  for (const text of ["id=ImageMagick", "id=ImageMagickX", "id=ImageMagick\t", "id=ImageMagick\r",
    "This text mentions ImageMagick.\n", "id=ImageMagic ",
    "id=ImageMagickX id=ImageMagick ", " ".repeat(256) + "id=ImageMagick\n"]) {
    assert.notEqual(classify(Buffer.from(text), true).mime, "image/x-miff", text);
  }
});

test("MIFF respects truncated samples, byte limits, and soft exclusions", () => {
  for (let length = 0; length < 15; length++) {
    assert.notEqual(classify(header.subarray(0, length), false).mime, "image/x-miff");
    assert.notEqual(classify(header, false, { parameters: { bytes: length } }).mime, "image/x-miff");
  }
  assert.equal(classify(header, false, { parameters: { bytes: 15 } }).mime, "image/x-miff");
  assert.notEqual(classify(header, false, { exclude: new Set(["soft"]) }).mime, "image/x-miff");
  assert.equal(sniffMimeType("/sample.miff", Buffer.from("ordinary text\n")), "text/plain");
});
