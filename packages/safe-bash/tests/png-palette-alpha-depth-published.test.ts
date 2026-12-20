import assert from "node:assert/strict";
import { test } from "node:test";
import { decodeImage, encodeImage, type RgbaImage } from "@poe-code/image-ast/portable";

test("bundled indexed PNG counts alpha-distinct colors before removing alpha", () => {
  const data = Uint8Array.from([0, 1, 64, 127, 254, 255].flatMap(alpha => [51, 87, 141, alpha]));
  const image: RgbaImage = { width: 3, height: 2, data, format: "pam", space: "srgb", channels: 4, depth: "uchar", density: 72, hasAlpha: true };
  let warnings = 0;
  const { data: png } = encodeImage(image, { format: "png", pngColorType: 3, pngBitDepth: 2, onPngBitDepthFallback() { warnings++; } });
  const decoded = decodeImage(png);
  assert.deepEqual([png[24], png[25]], [4, 3]);
  assert.equal(warnings, 1);
  assert.equal(decoded.pngPalette?.bytes.length, 18);
  assert.equal(decoded.pngPalette?.transparency, undefined);
  assert.deepEqual(decoded.data, data.map((value, index) => index % 4 === 3 ? 255 : value));
});
