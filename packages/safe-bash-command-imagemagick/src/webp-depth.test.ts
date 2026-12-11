import { expect, it } from "vitest";
import { decodeImage, encodePngImage } from "@poe-code/image-ast";

import { runMagickCliSync } from "./index.js";

for (const depth of [8, 16] as const)
it(`sync: lossless WebP rounds every ${depth}-bit sample`, async () => {
  const data16 = Uint16Array.from({ length: 256 * 256 * 4 }, (_, i) => i % 4 === 3 ? 65535 : Math.floor(i / 4));
  const data = Uint8Array.from(data16, value => value >>> 8);
  const input = encodePngImage({ width: 256, height: 256, format: "png", space: "b-w", channels: 1, hasAlpha: false, depth: depth === 16 ? "ushort" : "uchar", density: 72, data, ...(depth === 16 ? { data16 } : {}) }, { pngBitDepth: depth, pngColorType: 0 });
  const expected = depth === 16 ? Uint8Array.from(data16, value => Math.round(value / 257)) : data;
  const files = new Map([["/input.png", input]]);

  const argv = ["/input.png", "-define", "webp:lossless=true", "/output.webp"];

  const result = runMagickCliSync(argv, files);
  expect(result.stderr).toBe("");
  expect(result.exitCode).toBe(0);
  const output = files.get("/output.webp")!;
  const decoded = decodeImage(output);
  expect([decoded.width, decoded.height]).toEqual([256, 256]);
  expect(Buffer.from(decoded.data).equals(Buffer.from(expected))).toBe(true);
});
