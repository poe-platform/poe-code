import assert from "node:assert/strict";
import { test } from "node:test";
import { encodeImage, decodeImage } from "@poe-code/image-ast";

test("the selected image runtime compresses lossless WebP with encoding effort", () => {
  const width = 80, height = 61, data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++)
    data.set([x * 3, y * 4, x + y, 255], (y * width + x) * 4);
  const image = { format: "raw" as const, width, height, data, channels: 4 as const, depth: "uchar" as const, space: "srgb" as const, hasAlpha: false, density: 72 };
  const fast = encodeImage(image, { format: "webp", lossless: true, effort: 0 }).data;
  const slow = encodeImage(image, { format: "webp", lossless: true, effort: 6 }).data;
  assert.ok(slow.length < fast.length / 2);
  assert.deepEqual(decodeImage(slow).data, data);
});
