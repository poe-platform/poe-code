import { expect, it, vi } from "vitest";
import type { RgbaImage } from "../ast.js";
import { decodePngImage, encodePngImage } from "./png.js";
import { encodePngFromStorage } from "./png-storage.js";

for (const stored of [false, true]) for (const interlace of [false, true]) {
  for (const depth of [1, 2, 4] as const) for (const kind of ["gray8", "gray16", "rgb16", "alpha16", "exact"] as const) {
    it(`preserves ${kind} at requested depth ${depth}, stored=${stored}, interlace=${interlace}`, async () => {
      const high = kind.endsWith("16");
      const alpha = kind === "alpha16";
      const gray = kind !== "rgb16";
      const samples = [0, 1, 2, 3].flatMap(i => {
        const value = kind === "exact" ? (i % 2) * 255 : 1000 + i * 12345;
        return [value, gray ? value : value + 100, value, alpha ? 30000 : high ? 65535 : 255];
      });
      const data16 = high ? Uint16Array.from(samples) : undefined;
      const data = Uint8Array.from(samples, (value, i) => high ? value >>> 8 : kind === "exact" || i % 4 === 3 ? value : Math.round(value / 257));
      const image: RgbaImage = { width: 4, height: 1, data, ...(data16 ? { data16 } : {}), bitsPerSample: high ? 16 : 8, format: "png", space: gray ? "b-w" : "srgb", channels: alpha ? 2 : gray ? 1 : 3, hasAlpha: alpha, depth: high ? "ushort" : "uchar", density: 72 };
      const onPngBitDepthFallback = vi.fn();
      const options = { pngBitDepth: depth, pngInterlace: interlace, onPngBitDepthFallback };
      const chunks: Uint8Array[] = [];
      if (stored) {
        const backing = Buffer.concat([data, ...(data16 ? [new Uint8Array(data16.buffer)] : [])]);
        const storage = { allocate: vi.fn(), write: vi.fn(), async read(offset: number, length: number) { return backing.subarray(offset, offset + length); } };
        for await (const chunk of encodePngFromStorage({ ...image, position: 0, ...(data16 ? { storedData16: { position: data.length, length: data16.length } } : {}) }, storage, new AbortController().signal, options)) chunks.push(chunk);
      } else chunks.push(encodePngImage(image, options));
      const output = Buffer.concat(chunks);
      expect(output[24]).toBe(kind === "exact" || kind === "gray16" ? depth : high ? 16 : 8);
      const decoded = decodePngImage(output);
      expect(kind === "gray16" ? decoded.data : high ? decoded.data16 : decoded.data).toEqual(kind === "gray16" ? Uint8Array.from(data, (value, i) => i % 4 === 3 ? 255 : Math.round(value * (2 ** depth - 1) / 255) * 255 / (2 ** depth - 1)) : high ? data16 : data);
      expect(onPngBitDepthFallback).toHaveBeenCalledTimes(kind === "exact" || kind === "gray16" ? 0 : 1);
    });
  }
}
