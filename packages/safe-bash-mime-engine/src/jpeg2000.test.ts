import assert from "node:assert/strict";
import test from "node:test";
import { classify } from "./classify.js";
import { sniffMimeType } from "./index.js";

// file FILE5_45 magic/Magdir/jpeg: JP2 signature + brand at 20, and SOC/SIZ markers.
const jp2 = Buffer.from("0000000c6a5020200d0a870a00000014667479706a703220000000006a703220", "hex");
const codestream = Buffer.from("ff4fff510029000000000001000000010000000000000000000000010000000100000000000000000001070101", "hex");

for (const [header, minimum, description, mime] of [
  [jp2, 24, "JPEG 2000 Part 1 (JP2)", "image/jp2"],
  [codestream, 4, "JPEG 2000 codestream", "image/x-jp2-codestream"],
] as const) {
  test(`${mime} recognizes bounded prefixes and offset views`, () => {
    for (const bytes of [header, header.subarray(0, minimum), Buffer.concat([Buffer.of(0), header]).subarray(1)]) {
      for (const complete of [false, true]) {
        assert.deepEqual(classify(bytes, complete), { description, mime, encoding: "binary" });
      }
      assert.equal(sniffMimeType("/sample", bytes), mime);
    }
    for (let length = 0; length < minimum; length++) {
      assert.notEqual(classify(header.subarray(0, length), false).mime, mime);
    }
    assert.notEqual(classify(header, true, { parameters: { bytes: minimum - 1 } }).mime, mime);
    assert.notEqual(classify(header, true, { exclude: new Set(["soft"]) }).mime, mime);
    assert.notEqual(classify(Buffer.concat([Buffer.of(0), header]), true).mime, mime);
  });

  test(`${mime} rejects damaged signature bytes`, () => {
    for (let index = 0; index < (mime === "image/jp2" ? 12 : 4); index++) {
      const bytes = Buffer.from(header);
      bytes[index] = bytes[index]! ^ 1;
      assert.notEqual(classify(bytes, true).mime, mime);
    }
  });
}

test("JP2 requires its major brand and remains distinct from JPEG and text", () => {
  for (const brand of ["jpx ", "jpm ", "mjp2", "jp2x"]) {
    const bytes = Buffer.from(jp2);
    bytes.write(brand, 20, "ascii");
    assert.notEqual(classify(bytes, true).mime, "image/jp2");
  }
  assert.deepEqual(classify(jp2.subarray(0, 12), false), {
    description: "JPEG 2000", mime: "application/octet-stream", encoding: "binary",
  });
  assert.equal(classify(Buffer.from("ffd8ffe000104a46494600010100000100010000", "hex"), true).mime, "image/jpeg");
  assert.equal(classify(Buffer.from("ordinary text\n"), true).mime, "text/plain");
});
