import assert from "node:assert/strict";
import { test } from "node:test";
import sharp from "../src/image-ast.js";

test("the published image API exposes WebP filter strength", () => {
  const width = 32, height = 16, data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const value = 30 + x * 2 + (y < 8 ? 15 : 0);
    data.set([value, value, value, 255], (y * width + x) * 4);
  }
  const outputs = [0, 100].map(filterStrength =>
    sharp(data, { raw: { width, height, channels: 4 } })
      .webp({ quality: 45, lossless: false, filterStrength }).toBufferSync());
  assert.notDeepEqual(outputs[0], outputs[1]);
});
