import assert from "node:assert/strict";
import test from "node:test";
import { classify } from "./classify.js";

// Recorded Sharp headers and FILE5_45 magic/Magdir/riff descriptions.
const label = "RIFF (little-endian) data, Web/P image";
const sample = Buffer.from("52494646320000005745425056503820260000009001009d012a01000100014026", "hex");

test("WebP describes VP8 dimensions in little-endian order from bounded and offset views", () => {
  for (const [hex, dimensions] of [
    [sample.toString("hex"), "1x1"],
    ["52494646320000005745425056503820260000009001009d012a03000200014026", "3x2"],
    ["52494646400000005745425056503820340000001003009d012a110005003e6d2c", "17x5"],
    ["524946464800000057454250565038203c000000d003009d012a020000013e6d36", "2x256"],
    ["5249464652000000574542505650382046000000b004009d012a010203003e6d36", "513x3"],
  ] as const) {
    const header = Buffer.from(hex, "hex");
    for (const bytes of [header, header.subarray(0, 30), Buffer.concat([Buffer.of(0), header]).subarray(1)]) {
      for (const complete of [false, true]) assert.deepEqual(classify(bytes, complete), {
        description: `${label}, VP8 encoding, ${dimensions}, Scaling: [none]x[none], YUV color, decoders should clamp`,
        mime: "image/webp", encoding: "binary",
      });
    }
  }
});

test("WebP retains the RIFF description for VP8L, VP8X and unmatched VP8 keyframe signatures", () => {
  for (const hex of [
    "524946461e000000574542505650384c110000002f000000000750912695a1ff81",
    "524946464e00000057454250565038580a00000010000000000000000000414c50",
  ]) assert.deepEqual(classify(Buffer.from(hex, "hex"), false), { description: label, mime: "image/webp", encoding: "binary" });
  for (const offset of [23, 24, 25]) {
    const bytes = Buffer.from(sample);
    bytes[offset] = 0;
    assert.equal(classify(bytes, true).description, label);
  }
});

test("WebP describes only complete fields within the available prefix or byte cap", () => {
  for (let length = 0; length <= sample.length; length++) {
    const expected = label + (length >= 26 ? ", VP8 encoding" : "")
      + (length >= 28 ? ", 1" : "") + (length >= 30 ? "x1, Scaling:" : "")
      + (length >= 28 ? " [none]x[none], YUV color, decoders should clamp" : "");
    for (const value of [classify(sample.subarray(0, length), false), classify(sample, true, { parameters: { bytes: length } })]) {
      assert.equal(value.mime === "image/webp", length >= 16, `length ${length}`);
      if (length >= 16) assert.equal(value.description, expected, `length ${length}`);
    }
  }
  assert.notEqual(classify(sample, true, { exclude: new Set(["soft"]) }).mime, "image/webp");
});

test("WebP follows file 5.45 width-bit scaling, color and clamping descriptions", () => {
  // The reference uses the width bits for both scaling labels and color/clamping.
  for (const [flags, suffix] of [
    [0x40, ", YUV color, no clamping required"],
    [0x80, ", bad color specification, decoders should clamp"],
    [0xc0, ", bad color specification, no clamping required"],
  ] as const) {
    const bytes = Buffer.from(sample);
    bytes[27] = flags;
    bytes[29] = 0xc0;
    assert.equal(classify(bytes, true).description, `${label}, VP8 encoding, 1x1, Scaling:${suffix}`);
  }
});
