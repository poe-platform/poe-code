import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { encodeImage, decodeImage } from "../src/image-ast.js";

test("the bundled image SDK rounds 2x2 JPEG chroma before encoding", () => {
  const width = 63, height = 47, data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    data.set([(x * 29 + y * 17) % 256, (x * 13 + y * 31) % 256, (x * 47 + y * 7) % 256, 255], (y * width + x) * 4);
  }
  const jpeg = encodeImage({ format: "raw", width, height, data, space: "srgb", channels: 3, depth: "uchar", density: 72, hasAlpha: false },
    { format: "jpeg", quality: 75, samplingFactor: "2x2" }).data;
  // ImageMagick 7.1.2-37 Q8, decoded by Sharp 0.34.5.
  assert.equal(createHash("sha256").update(decodeImage(jpeg).data).digest("hex"),
    "04855329fdb099ee1f129c9769140e6fe04076cc0ef2938c9d0ec7c78fd79153");
});
