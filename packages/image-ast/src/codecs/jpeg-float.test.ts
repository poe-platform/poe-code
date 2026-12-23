import { expect, it, vi } from "vitest";
import type { RgbaImage } from "../ast.js";
import { decodeJpegImage, encodeJpegImage } from "./jpeg.js";
import { encodeJpegFromStorage } from "./jpeg-storage.js";
import cases from "./jpeg-float-cases.json" with { type: "json" };

// ImageMagick 7.1.2-35 Q16-HDRI, quality 92 (75 for the named control),
// sampling 1x1. Decode the recorded native JPEG and our output identically:
// metadata and entropy coding are deliberately outside this comparison.
it.each(cases)("matches native floating DCT pixels: $name", async ({ name, jpeg }) => {
  const gray = name.startsWith("gray");
  const data = new Uint8Array(8 * 8 * 4);
  for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) {
    const red = (37 * x + 19 * y) % 256;
    data.set([red, gray ? red : (73 * x + 11 * y) % 256, gray ? red : (13 * x + 97 * y) % 256, 255], (y * 8 + x) * 4);
  }
  const original = data.slice();
  const image: RgbaImage = { width: 8, height: 8, data, format: "raw", space: gray ? "b-w" : "srgb", channels: gray ? 1 : 3, depth: "uchar", density: 72, hasAlpha: false };
  const options: Parameters<typeof encodeJpegImage>[1] = {
    quality: name.endsWith("q75") ? 75 : 92,
    samplingFactor: "1x1",
    jpegDctMethod: name.endsWith("integer") ? "integer" : name.endsWith("fastest") ? "fastest" : "float"
  };
  const encoded = encodeJpegImage(image, options);
  expect(decodeJpegImage(encoded).data).toEqual(decodeJpegImage(Buffer.from(jpeg, "base64")).data);

  const storage = {
    allocate: vi.fn(() => { throw new Error("unexpected allocation"); }),
    write: vi.fn(async () => { throw new Error("unexpected write"); }),
    read: vi.fn(async (position: number, length: number) => {
      expect(position).toBeGreaterThanOrEqual(8);
      expect(position + length).toBeLessThanOrEqual(8 + data.length);
      return data.subarray(position - 8, position - 8 + length);
    })
  };
  const chunks: Uint8Array[] = [];
  for await (const chunk of encodeJpegFromStorage({ ...image, position: 8 }, storage, new AbortController().signal, options)) {
    expect(chunk.length).toBeLessThanOrEqual(4096);
    chunks.push(chunk);
  }
  expect(Buffer.concat(chunks)).toEqual(Buffer.from(encoded));
  expect(data).toEqual(original);
  expect(storage.allocate).not.toHaveBeenCalled();
  expect(storage.write).not.toHaveBeenCalled();
});
