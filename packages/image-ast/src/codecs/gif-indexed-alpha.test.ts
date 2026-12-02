import { createRequire } from "node:module";
import { expect, it, vi } from "vitest";
import type { RgbaImage } from "../ast.js";
import { encodeGifImage } from "./gif.js";
import { encodeGifFromStorage } from "./gif-storage.js";

const sharp = createRequire(import.meta.url)("sharp") as typeof import("sharp");
for (const retained of [false, true]) {
  it.each([
    [[255, 200, 150], [255, 255, 0]],
    [[255, 100, 50], [255, 255, 0]],
    [[0, 0, 100], [0, 255, 255]],
    [[100, 100, 200], [0, 255, 255]]
  ])(`selects the first lowest-alpha indexed color (retained=${retained}, alpha=%s)`, async (alpha, expected) => {
    const data = Uint8Array.of(255, 0, 0, alpha[0]!, 0, 255, 0, alpha[1]!, 0, 0, 255, alpha[2]!);
    const image: RgbaImage = { width: 3, height: 1, data, format: "png", space: "srgb", channels: 4, hasAlpha: true, depth: "uchar", density: 72,
      isPalette: true, pngPalette: { bytes: Uint8Array.of(255, 0, 0, 0, 255, 0, 0, 0, 255), depth: 8, transparency: Uint8Array.from(alpha) } };
    for (const mode of ["indexed", "truecolor", "edited"] as const) {
      const current = mode === "truecolor" ? { ...image, isPalette: false } : mode === "edited" ? { ...image, data: image.data.map((v, i) => i === 0 ? 254 : v) } : image;
      const chunks: Uint8Array[] = [];
      if (retained) {
        const storage = { allocate: vi.fn(), write: vi.fn(), read: vi.fn(async (offset: number, length: number) => current.data.slice(offset, offset + length)) };
        for await (const chunk of encodeGifFromStorage({ ...current, position: 0 }, storage, new AbortController().signal)) chunks.push(chunk);
      } else chunks.push(encodeGifImage(current));
      const pixels = await sharp(Buffer.concat(chunks)).ensureAlpha().raw().toBuffer();
      for (let x = 0; x < 3; x++) {
        const opacity = mode === "indexed" ? expected[x] : alpha[x]! < 128 ? 0 : 255;
        expect(pixels[x * 4 + 3]).toBe(opacity);
        if (opacity) expect(pixels.subarray(x * 4, x * 4 + 3)).toEqual(Buffer.from(current.data.subarray(x * 4, x * 4 + 3)));
      }
    }
  });
}
