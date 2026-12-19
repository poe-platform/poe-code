import assert from "node:assert/strict";
import test from "node:test";
import { classify } from "./classify.js";
import { sniffMimeType } from "./index.js";

// FILE5_45 magic/Magdir/msdos: cur-ico-dir and ico-entry.
const icon = Buffer.from(
  "00000100010001010000010018003000000016000000280000000100000002000000"
  + "0100180000000000000000000000000000000000000000000000000000000000ff0000000000", "hex");

test("ICO describes a DIB icon without changing MIME or requiring raster bytes", () => {
  for (const bytes of [icon, icon.subarray(0, 22), Buffer.concat([Buffer.of(255), icon]).subarray(1)]) {
    assert.deepEqual(classify(bytes, false), {
      description: "MS Windows icon resource - 1 icon, 1x1, 24 bits/pixel",
      mime: "image/vnd.microsoft.icon", encoding: "binary",
    });
    assert.equal(sniffMimeType("/input", bytes), "image/vnd.microsoft.icon");
  }
});

test("ICO reports directory dimensions and only depths above one", () => {
  for (const [width, height] of [[1, 1], [16, 32], [48, 64], [0, 16], [32, 0], [0, 0]]) {
    for (const depth of [0, 1, 4, 8, 24, 32, 256]) {
      const bytes = Buffer.from(icon);
      bytes[6] = width!;
      bytes[7] = height!;
      bytes.writeUInt16LE(depth, 12);
      assert.equal(classify(bytes, true).description,
        `MS Windows icon resource - 1 icon, ${width || 256}x${height || 256}${depth > 1 ? `, ${depth} bits/pixel` : ""}`);
    }
  }
});

test("ICO reports at most two directory entries and respects available fields", () => {
  const bytes = Buffer.alloc(54);
  bytes.set([0, 0, 1, 0, 3, 0]);
  for (const [index, size] of [16, 32, 48].entries()) {
    bytes[6 + index * 16] = size;
    bytes[7 + index * 16] = size;
    bytes.writeUInt16LE(24, 12 + index * 16);
  }
  const first = "MS Windows icon resource - 3 icons, 16x16, 24 bits/pixel";
  for (const [length, suffix] of [[22, ""], [23, ", 32x"], [24, ", 32x32"], [29, ", 32x32"],
    [30, ", 32x32, 24 bits/pixel"], [54, ", 32x32, 24 bits/pixel"]] as const) {
    assert.equal(classify(bytes.subarray(0, length), false).description, first + suffix);
    assert.equal(classify(bytes, false, { parameters: { bytes: length } }).description, first + suffix);
  }
  bytes.writeUInt16LE(65535, 4);
  assert.equal(classify(bytes, true).description,
    "MS Windows icon resource - 65535 icons, 16x16, 24 bits/pixel, 32x32, 24 bits/pixel");
});

test("ICO preserves short-header fallback, signature validation and exclusions", () => {
  for (let length = 0; length < 22; length++) {
    assert.notEqual(classify(icon.subarray(0, length), true).mime, "image/vnd.microsoft.icon");
  }
  for (const [offset, value] of [[0, 1], [2, 3], [3, 1], [4, 0]] as const) {
    const bytes = Buffer.from(icon);
    bytes[offset] = value;
    assert.notEqual(classify(bytes, true).mime, "image/vnd.microsoft.icon");
  }
  assert.notEqual(classify(icon, false, { parameters: { bytes: 21 } }).mime, "image/vnd.microsoft.icon");
  assert.notEqual(classify(icon, true, { exclude: new Set(["soft"]) }).mime, "image/vnd.microsoft.icon");
  assert.equal(sniffMimeType("/sample.ico", Buffer.from("ordinary text\n")), "text/plain");
});
