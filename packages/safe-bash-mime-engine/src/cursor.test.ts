import assert from "node:assert/strict";
import test from "node:test";
import { classify } from "./classify.js";
import { sniffMimeType } from "./index.js";

// One 1x1, 32-bit DIB cursor: directory, BITMAPINFOHEADER, pixel and AND mask.
// FILE5_45 magic/Magdir/msdos: Windows cursors and cur-ico-dir.
const cursor = Buffer.from(
  "00000200010001010000000000003000000016000000"
  + "28000000010000000200000001002000000000000800000000000000000000000000000000000000"
  + "000000ff00000000", "hex");

test("CUR signatures identify cursor resources independently of ICO", () => {
  for (const complete of [false, true]) {
    const padded = Buffer.concat([Buffer.of(0), cursor]);
    assert.deepEqual(classify(padded.subarray(1), complete), {
      description: "MS Windows cursor resource", mime: "image/x-win-bitmap", encoding: "binary",
    });
  }
  assert.equal(sniffMimeType("/sample", cursor), "image/x-win-bitmap");
  const icon = Buffer.from(cursor);
  icon[2] = 1;
  icon.writeUInt16LE(1, 10);
  icon.writeUInt16LE(32, 12);
  assert.deepEqual(classify(icon, true), {
    description: "MS Windows icon resource - 1 icon, 1x1, 32 bits/pixel", mime: "image/vnd.microsoft.icon", encoding: "binary",
  });
  const alternate = Buffer.from(cursor);
  alternate[9] = 255;
  alternate.writeUInt16LE(1, 10);
  alternate.writeUInt16LE(1, 12);
  assert.equal(classify(alternate, true).mime, "image/x-win-bitmap");
});

test("CUR requires its directory signature and four available payload bytes", () => {
  for (const [offset, value] of [[0, 1], [2, 3], [3, 1], [4, 0], [9, 1], [18, 20], [18, 6], [21, 255]]) {
    const bytes = Buffer.from(cursor);
    bytes[offset!] = value!;
    assert.notEqual(classify(bytes, true).mime, "image/x-win-bitmap", `byte ${offset} = ${value}`);
  }
  for (let length = 0; length < 26; length++) {
    assert.notEqual(classify(cursor.subarray(0, length), true).mime, "image/x-win-bitmap", `length ${length}`);
  }
  assert.equal(classify(cursor.subarray(0, 26), false).mime, "image/x-win-bitmap");
  assert.notEqual(classify(cursor, false, { parameters: { bytes: 25 } }).mime, "image/x-win-bitmap");
  assert.equal(classify(cursor, false, { parameters: { bytes: 26 } }).mime, "image/x-win-bitmap");
  assert.notEqual(classify(cursor, true, { exclude: new Set(["soft"]) }).mime, "image/x-win-bitmap");
  assert.equal(sniffMimeType("/sample.cur", Buffer.from("ordinary text\n")), "text/plain");
});
