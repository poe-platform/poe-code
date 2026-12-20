import { expect, it, vi } from "vitest";
import type { RgbaImage } from "../ast.js";
import { decodePngImage, encodePngImage } from "./png.js";
import { encodePngFromStorage } from "./png-storage.js";

// ImageMagick 7.1.2-35 and 7.1.2-38 Q16-HDRI agree: incompatible
// two-bit grayscale falls back to opaque RGB without a tRNS chunk.
const cases = [
  { name: "same RGB with mixed alpha", data: Uint8Array.from([0, 1, 64, 127, 254, 255].flatMap(alpha => [51, 87, 141, alpha])) },
  { name: "distinct transparent colors", data: Uint8Array.of(255, 0, 0, 0, 0, 255, 0, 0, 0, 0, 255, 0, 17, 33, 49, 0, 255, 255, 255, 0, 0, 0, 0, 0) }
];

for (const stored of [false, true]) {
  it.each(cases)(`omits an invalid grayscale fallback key: $name, stored=${stored}`, async ({ data }) => {
    const image: RgbaImage = { width: 3, height: 2, data, format: "pam", space: "srgb", channels: 4, depth: "uchar", density: 72, hasAlpha: true };
    const original = data.slice();
    const fallback = vi.fn();
    const warning = vi.fn();
    const options = { pngColorType: 0 as const, pngBitDepth: 2 as const, onPngBitDepthFallback: fallback, onPngWarning: warning };
    const chunks: Uint8Array[] = [];
    if (stored) {
      const storage = { allocate: vi.fn(), write: vi.fn(), read: vi.fn(async (offset: number, length: number) => data.slice(offset, offset + length)) };
      for await (const chunk of encodePngFromStorage({ ...image, position: 0 }, storage, new AbortController().signal, options)) chunks.push(chunk);
    } else chunks.push(encodePngImage(image, options));
    const output = Buffer.concat(chunks);
    expect([output[24], output[25]]).toEqual([8, 2]);
    expect(fallback).toHaveBeenCalledTimes(1);
    expect(warning.mock.calls).toEqual([["tRNS chunk has out-of-range samples for bit_depth"], ["Ignoring attempt to write 16-bit tRNS chunk when bit_depth is 8"]]);
    for (let offset = 8; offset < output.length; offset += output.readUInt32BE(offset) + 12) {
      expect(output.toString("ascii", offset + 4, offset + 8)).not.toBe("tRNS");
    }
    expect(decodePngImage(output).data).toEqual(data.map((value, index) => index % 4 === 3 ? 255 : value));
    expect(data).toEqual(original);
  });
}
