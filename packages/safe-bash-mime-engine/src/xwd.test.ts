import assert from "node:assert/strict";
import test from "node:test";
import { classify } from "./classify.js";
import { sniffMimeType } from "./index.js";

// FILE5_45 magic/Magdir/images: X11 XWD's 25 big-endian header words.
// A 1x1, 24-bit ZPixmap header with an empty window name; no pixel decoding.
const header = Buffer.alloc(101);
[101, 7, 2, 24, 1, 1, 0, 0, 32, 0, 32, 32, 4, 4,
  0xff0000, 0xff00, 0xff, 8, 256, 0, 1, 1, 0, 0, 0]
  .forEach((value, index) => header.writeUInt32BE(value, index * 4));
const expected = {
  description: "X-Window screen dump image data, version X11",
  mime: "image/x-xwindowdump", encoding: "binary",
};

test("XWD recognizes extensionless X11 headers and incomplete file prefixes", () => {
  const padded = Buffer.concat([Buffer.of(255), header]);
  for (const complete of [false, true]) {
    assert.deepEqual(classify(padded.subarray(1), complete), expected);
  }
  assert.equal(sniffMimeType("/sample", header), expected.mime);
  for (const [offset, value] of [[0, 100], [0, 0xffffffff], [8, 0], [8, 1], [12, 0], [12, 32]] as const) {
    const bytes = Buffer.from(header);
    bytes.writeUInt32BE(value, offset);
    assert.deepEqual(classify(bytes.subarray(0, 100), false), expected);
  }
});

test("XWD requires every signature predicate and big-endian words", () => {
  for (const [offset, value] of [[0, 99], [4, 6], [4, 8], [8, 3], [8, 0xffffffff], [12, 33], [12, 0xffffffff]] as const) {
    const bytes = Buffer.from(header);
    bytes.writeUInt32BE(value, offset);
    assert.equal(classify(bytes, true).mime, "application/octet-stream");
  }
  const littleEndian = Buffer.from(header);
  for (let offset = 0; offset < 100; offset += 4) {
    littleEndian.writeUInt32LE(header.readUInt32BE(offset), offset);
  }
  assert.notEqual(classify(littleEndian, true).mime, expected.mime);
  assert.notEqual(classify(Buffer.concat([Buffer.of(0), header]), true).mime, expected.mime);
});

test("XWD requires the complete border field within the supplied sniff budget", () => {
  for (let length = 0; length < 100; length++) {
    assert.notEqual(classify(header.subarray(0, length), false).mime, expected.mime);
    assert.notEqual(classify(header, true, { parameters: { bytes: length } }).mime, expected.mime);
  }
  assert.deepEqual(classify(header, false, { parameters: { bytes: 100 } }), expected);
  assert.notEqual(classify(header, true, { exclude: new Set(["soft"]) }).mime, expected.mime);
  assert.equal(sniffMimeType("/sample.xwd", Buffer.from("ordinary text\n")), "text/plain");
});
