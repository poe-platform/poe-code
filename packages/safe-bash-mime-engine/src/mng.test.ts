import assert from "node:assert/strict";
import test from "node:test";
import { classify } from "./classify.js";
import { sniffMimeType } from "./index.js";

// FILE5_45 magic/Magdir/animation: MNG signature and big-endian MHDR dimensions.
const header = Buffer.from("8a4d4e470d0a1a0a0000001c4d484452000000100000000c000003e8000000010000000100000001000000018251303d", "hex");

test("MNG reports video MIME and available dimensions from an extensionless header", () => {
  for (const complete of [false, true]) {
    const padded = Buffer.concat([Buffer.of(0), header]);
    assert.deepEqual(classify(padded.subarray(1), complete), {
      description: "MNG video data, 16 x 12", mime: "video/x-mng", encoding: "binary",
    });
  }
  assert.equal(sniffMimeType("/sample", header), "video/x-mng");
});

test("MNG limits dimension reads to the supplied prefix", () => {
  for (const [length, description] of [
    [4, "MNG video data,"], [7, "MNG video data,"], [8, "MNG video data,"],
    [19, "MNG video data,"], [20, "MNG video data, 16 x"],
    [23, "MNG video data, 16 x"], [24, "MNG video data, 16 x 12"],
  ] as const) {
    assert.equal(classify(header.subarray(0, length), false).description, description);
    assert.equal(classify(header, false, { parameters: { bytes: length } }).description, description);
  }
  for (let length = 0; length < 4; length++) {
    assert.notEqual(classify(header.subarray(0, length), true).mime, "video/x-mng");
  }
  const corrupted = Buffer.from(header);
  corrupted[7] = 0;
  assert.deepEqual(classify(corrupted, false), {
    description: "MNG video data, CORRUPTED,", mime: "video/x-mng", encoding: "binary",
  });
});

test("MNG requires its own signature at offset zero and honors soft exclusion", () => {
  for (const bytes of [
    Buffer.concat([Buffer.of(0), header]), Buffer.from("8b4a4e470d0a1a0a", "hex"),
    Buffer.from("89504e470d0a1a0a", "hex"), Buffer.from("8a4d4e480d0a1a0a", "hex"),
  ]) assert.notEqual(classify(bytes, true).mime, "video/x-mng");
  assert.notEqual(classify(header, false, { exclude: new Set(["soft"]) }).mime, "video/x-mng");
  assert.equal(sniffMimeType("/sample.mng", Buffer.from("ordinary text\n")), "text/plain");
});
