import assert from "node:assert/strict";
import { test } from "node:test";
import { encodeImage, decodeImage } from "@poe-code/image-ast";

test("the selected image SDK honors low-memory WebP encoding", () => {
  const width = 80, height = 61, data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++)
    data.set([(x * 17 + y * 3) % 256, (x * 5 + y * 19) % 256, (x * 11 + y * 7) % 256, (x * 7 + y * 11) % 256], (y * width + x) * 4);
  const image = { format: "raw" as const, width, height, data, channels: 4 as const, depth: "uchar" as const, space: "srgb" as const, hasAlpha: true, density: 72 };
  const options = { format: "webp" as const, quality: 45, lossless: false };
  const normal = encodeImage(image, options).data;
  const low = encodeImage(image, { ...options, lowMemory: true }).data;
  assert.notDeepEqual(low, normal);
  assert.deepEqual(decodeImage(low).data, decodeImage(normal).data);
});
