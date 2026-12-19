import assert from "node:assert/strict";
import test from "node:test";
import { classify } from "./classify.js";
import { sniffMimeType } from "./index.js";

// Headers of the 16 x 12 RGB fixtures; descriptions recorded with file 5.45.
for (const version of [1, 2]) {
  const header = Buffer.from("38425053000100000000000000030000000c0000001000080003", "hex");
  header.writeUInt16BE(version, 4);
  const description = `Adobe Photoshop Image${version === 2 ? " (PSB)" : ""}, 16 x 12`;

  test(`Photoshop version ${version} identifies a bounded header and a nonzero byte offset`, () => {
    const padded = Buffer.concat([Buffer.alloc(7), header]);
    for (const bytes of [header, padded.subarray(7)]) {
      assert.deepEqual(classify(bytes, false), {
        description: description + ", RGB, 3x 8-bit channels",
        mime: "image/vnd.adobe.photoshop",
        encoding: "binary",
      });
      assert.equal(sniffMimeType("/sample", bytes), "image/vnd.adobe.photoshop");
      assert.equal(classify(bytes, false, { parameters: { bytes: 22 } }).mime, "image/vnd.adobe.photoshop");
      assert.equal(classify(bytes, false, { parameters: { bytes: 21 } }).mime, "application/octet-stream");
      assert.equal(classify(bytes, false, { exclude: new Set(["soft"]) }).mime, "application/octet-stream");
    }
  });

  test(`Photoshop version ${version} rejects incomplete, unrelated and zero-width headers`, () => {
    for (let length = 0; length < 22; length++) {
      assert.notEqual(classify(header.subarray(0, length), false).mime, "image/vnd.adobe.photoshop");
    }
    for (const [offset, value] of [[0, 0], [4, 0], [4, 3], [18, 0]] as const) {
      const bytes = Buffer.from(header);
      if (offset === 18) bytes.writeUInt32BE(value, offset);
      else bytes.writeUInt16BE(value, offset);
      assert.equal(classify(bytes, true).mime, "application/octet-stream");
    }
    assert.equal(sniffMimeType("/sample.psd", Buffer.from("ordinary text\n")), "text/plain");
  });
}
