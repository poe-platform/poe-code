import { expect, it, vi } from "vitest";
import type { RgbaImage } from "../ast.js";
import { decodePngImage, encodePngImage } from "./png.js";
import { encodePngFromStorage } from "./png-storage.js";

for (const stored of [false, true]) {
  it(`honors forced opacity with automatic palettes, stored=${stored}`, async () => {
    const image: RgbaImage = { width: 1, height: 1, data: Uint8Array.of(12, 34, 56, 78), format: "png", space: "srgb", channels: 4, depth: "uchar", density: 72, hasAlpha: true };
    const options = { palette: true, forceOpaque: true };
    const chunks: Uint8Array[] = [];
    if (stored) {
      const storage = { allocate: vi.fn(), read: vi.fn(async () => image.data), write: vi.fn() };
      for await (const chunk of encodePngFromStorage({ ...image, position: 0 }, storage, new AbortController().signal, options)) chunks.push(chunk);
    } else chunks.push(encodePngImage(image, options));
    expect(Array.from(decodePngImage(Buffer.concat(chunks)).data)).toEqual([12, 34, 56, 255]);
  });
}

for (const stored of [false, true]) {
  for (const interlace of [false, true]) {
    it.each([16, 256])(`discards alpha without losing explicit indexed colors, stored=${stored}, interlace=${interlace}, colors=%i`, async colors => {
      const data = Uint8Array.from({ length: colors * 4 }, (_, i) => {
        const pixel = Math.floor(i / 4);
        return [pixel, 255 - pixel, (pixel * 17) % 256, pixel][i % 4]!;
      });
      const image: RgbaImage = { width: colors, height: 1, data, format: "png", space: "srgb", channels: 4, depth: "uchar", density: 72, hasAlpha: true };
      const original = data.slice();
      for (const mode of ["indexed", "png8", "normal"] as const) {
        const options = { pngInterlace: interlace, ...(mode === "indexed" ? { pngColorType: 3 as const } : mode === "png8" ? { pngCoder: "png8" as const } : {}) };
        const chunks: Uint8Array[] = [];
        if (stored) {
          const storage = { allocate: vi.fn(), read: vi.fn(async (offset: number, length: number) => data.subarray(offset, offset + length)), write: vi.fn() };
          for await (const chunk of encodePngFromStorage({ ...image, position: 0 }, storage, new AbortController().signal, options)) chunks.push(chunk);
        } else chunks.push(encodePngImage(image, options));
        const output = Buffer.concat(chunks);
        const decoded = decodePngImage(output);
        if (mode === "indexed") {
          expect([output[24], output[25]]).toEqual([colors === 16 ? 4 : 8, 3]);
          expect(decoded.pngPalette?.bytes.length).toBe(colors * 3);
          expect(decoded.pngPalette?.transparency).toBeUndefined();
          expect(decoded.data).toEqual(data.map((value, i) => i % 4 === 3 ? 255 : value));
        } else if (mode === "normal") expect(decoded.data).toEqual(data);
        else {
          for (let i = 0; i < colors; i++) {
            expect(decoded.data[i * 4 + 3]).toBe(i < 128 ? 0 : 255);
            if (i >= 128) expect(decoded.data.subarray(i * 4, i * 4 + 3)).toEqual(data.subarray(i * 4, i * 4 + 3));
          }
        }
        expect(data).toEqual(original);
      }
    });
  }
}
