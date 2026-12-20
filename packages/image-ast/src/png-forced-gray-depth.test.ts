import { createRequire } from "node:module";
import { expect, it, vi } from "vitest";
import type { RgbaImage } from "./ast.js";
import { encodePngImage } from "./codecs/png.js";
import { encodePngFromStorage, type ImageByteStorage } from "./codecs/png-storage.js";

const sharp = createRequire(import.meta.url)("sharp") as typeof import("sharp");
const ramp = [0, 50, 125, 200, 255];
// ImageMagick 7.1.2-35 and 7.1.2-38 Q16-HDRI, forced grayscale PNG.
const samples = { 1: [0, 255, 255, 255, 255], 2: [0, 170, 85, 0, 255], 4: [0, 34, 221, 136, 255] };

for (const retained of [false, true])
for (const depth of [1, 2, 4] as const)
for (const interlace of [false, true])
for (const forced of [false, true])
it(`encodes gray depth ${depth}, retained=${retained}, interlace=${interlace}, forced=${forced}`, async () => {
  const width = 2053, height = 9;
  const data = Uint8Array.from({ length: width * height * 4 }, (_, i) => i % 4 === 3 ? 255 : ramp[Math.floor(i / 4) % ramp.length]!);
  const image: RgbaImage = { width, height, data, channels: 1, space: "b-w", depth: "uchar", bitsPerSample: 8, format: "png", hasAlpha: false };
  const fallback = vi.fn();
  const options = { pngBitDepth: depth, pngInterlace: interlace, ...(forced ? { pngColorType: 0 as const } : {}), onPngBitDepthFallback: fallback };
  let output: Uint8Array;
  if (retained) {
    const page = new Uint8Array(4096);
    const storage: ImageByteStorage = {
      async read(position, length) {
        expect(length).toBeLessThanOrEqual(page.length);
        page.fill(0);
        page.set(data.subarray(position, position + length));
        return page.subarray(0, length);
      },
      async write() { throw new Error("Encoding must not modify its source"); },
      allocate() { throw new Error("Encoding must not allocate backing storage"); }
    };
    const chunks: Uint8Array[] = [];
    for await (const chunk of encodePngFromStorage({ ...image, position: 0 }, storage, new AbortController().signal, options)) {
      expect(chunk.length).toBeLessThanOrEqual(4096);
      chunks.push(chunk);
    }
    output = Buffer.concat(chunks);
  } else output = encodePngImage(image, options);
  expect(fallback).toHaveBeenCalledTimes(forced ? 0 : 1);
  expect(Array.from(output.subarray(24, 26))).toEqual([forced ? depth : 8, 0]);
  expect(output[28]).toBe(interlace ? 1 : 0);
  const decoded = await sharp(output).ensureAlpha().raw().toBuffer();
  const expected = Uint8Array.from(data, (value, i) => i % 4 === 3 || !forced ? value : samples[depth][Math.floor(i / 4) % ramp.length]!);
  expect(decoded.equals(expected)).toBe(true);
});
