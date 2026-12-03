import { expect, it, vi } from "vitest";
import { decodePngImage, encodePngImage } from "./png.js";
import { encodePngFromStorage } from "./png-storage.js";

for (const stored of [false, true])
for (const interlace of [false, true])
for (const depth of [1, 2, 4] as const) {
  it(`selects an exact palette after depth ${depth} fallback, stored=${stored}, interlace=${interlace}`, async () => {
    const data = Uint8Array.from({ length: 53 * 4 }, (_, i) => i % 4 === 3 ? 255 : Math.floor(i / 4) + i % 4);
    const image = { width: 53, height: 1, data };
    const onPngBitDepthFallback = vi.fn();
    const options = { palette: true, pngBitDepth: depth, pngInterlace: interlace, onPngBitDepthFallback };
    const chunks: Uint8Array[] = [];
    if (stored) {
      const storage = { allocate: vi.fn(), write: vi.fn(), async read(offset: number, length: number) { return data.subarray(offset, offset + length); } };
      for await (const chunk of encodePngFromStorage({ ...image, position: 0 }, storage, new AbortController().signal, options)) chunks.push(chunk);
    } else chunks.push(encodePngImage(image, options));
    const output = Buffer.concat(chunks);
    expect(Array.from(output.subarray(24, 26))).toEqual([8, 3]);
    const decoded = decodePngImage(output);
    expect(decoded.data).toEqual(data);
    expect(decoded.pngPalette!.bytes.length / 3).toBe(53);
    expect(onPngBitDepthFallback).toHaveBeenCalledTimes(1);
  });
}
