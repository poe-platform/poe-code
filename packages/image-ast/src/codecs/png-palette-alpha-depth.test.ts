import { expect, it, vi } from "vitest";
import type { RgbaImage } from "../ast.js";
import { decodePngImage, encodePngImage } from "./png.js";
import { encodePngFromStorage } from "./png-storage.js";

// Recorded ImageMagick 7.1.2 Q16-HDRI results: alpha distinguishes palette
// entries even when explicit indexed output subsequently discards transparency.
const cases = [
  { name: "same RGB", data: Uint8Array.from([0, 1, 64, 127, 254, 255].flatMap(alpha => [51, 87, 141, alpha])) },
  { name: "four gray shades", data: Uint8Array.of(0, 0, 0, 0, 85, 85, 85, 255, 170, 170, 170, 128, 255, 255, 255, 255, 85, 85, 85, 0, 170, 170, 170, 64) }
];

for (const stored of [false, true]) for (const interlace of [false, true]) {
  it.each(cases)(`counts alpha-distinct palette entries for $name, stored=${stored}, interlace=${interlace}`, async ({ data }) => {
    const image: RgbaImage = { width: 3, height: 2, data, format: "png", space: "srgb", channels: 4, depth: "uchar", density: 72, hasAlpha: true };
    const original = data.slice();
    const onPngBitDepthFallback = vi.fn();
    const options = { pngColorType: 3 as const, pngBitDepth: 2 as const, pngInterlace: interlace, onPngBitDepthFallback };
    const chunks: Uint8Array[] = [];
    if (stored) {
      const storage = { allocate: vi.fn(), read: vi.fn(async (offset: number, length: number) => data.subarray(offset, offset + length)), write: vi.fn() };
      for await (const chunk of encodePngFromStorage({ ...image, position: 0 }, storage, new AbortController().signal, options)) chunks.push(chunk);
    } else chunks.push(encodePngImage(image, options));
    const bytes = Buffer.concat(chunks);
    const decoded = decodePngImage(bytes);
    expect([bytes[24], bytes[25]]).toEqual([4, 3]);
    expect(onPngBitDepthFallback).toHaveBeenCalledTimes(1);
    expect(decoded.pngPalette?.bytes.length).toBe(18);
    expect(decoded.pngPalette?.transparency).toBeUndefined();
    expect(decoded.data).toEqual(data.map((value, index) => index % 4 === 3 ? 255 : value));
    expect(data).toEqual(original);
  });
}
