import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { dictGet } from "../ast.js";
import { PdfDocument } from "../document.js";
import { createIccColorTransform } from "./icc-color.js";

const document = PdfDocument.load(readFileSync(new URL("../fixtures/libreoffice-pattern-fill.pdf", import.meta.url)));
const stream = [...document.cos.objects.values()].map(object => object.value).find(node => node.kind === "stream" && dictGet(node.dict, "N"));
if (stream?.kind !== "stream") throw new Error("Missing ICC fixture");
const profile = document.cos.decodeStream(stream);

it.each([
  [[0, 0, 0, 0], [255, 255, 255]], [[0, 1, 1, 0], [237, 28, 36]],
  [[.2, .7, .9, .1], [185, 97, 51]], [[1, 0, 0, 0], [0, 174, 239]],
  [[0, 0, 0, 1], [35, 31, 32]], [[.5, .5, .5, .5], [82, 75, 72]],
])("matches LittleCMS SWOP to sRGB: %j", (input, expected) => {
  // LittleCMS 2, perceptual intent, double CMYK percentages to 8-bit sRGB.
  const actual = createIccColorTransform(profile)!(input).map(value => Math.round(value * 255));
  expected.forEach((value, index) => expect(Math.abs(actual[index]! - value)).toBeLessThanOrEqual(2));
});

it.each([
  [0, 4, 0], [8, 1, 5], [9, 1, 4], [10, 1, 0], [10, 1, 255],
  [48, 2, 0], [48, 2, 65535], [50, 2, 1], [50, 2, 65535],
])("rejects malformed LUT field %i (%i bytes, value %i)", (field, width, value) => {
  const bytes = new Uint8Array(profile), view = new DataView(bytes.buffer);
  for (let i = 0; i < view.getUint32(128); i++) {
    const at = 132 + i * 12;
    if (view.getUint32(at) !== 0x41324230) continue;
    const offset = view.getUint32(at + 4) + field;
    if (width === 1) view.setUint8(offset, value);
    else if (width === 2) view.setUint16(offset, value);
    else view.setUint32(offset, value);
  }
  expect(createIccColorTransform(bytes)).toBeUndefined();
});
