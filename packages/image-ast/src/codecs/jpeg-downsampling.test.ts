import { createHash } from "node:crypto";
import sharp from "sharp";
import { expect, it, vi } from "vitest";
import type { RgbaImage } from "../ast.js";
import { encodeJpegImage } from "./jpeg.js";
import { encodeJpegFromStorage } from "./jpeg-storage.js";
import cases from "./jpeg-downsampling-cases.json" with { type: "json" };

// ImageMagick 7.1.2-37 Q8 (@imagemagick/magick-wasm 0.0.47), decoded by Sharp 0.34.5.
// Odd dimensions exercise edge padding across multiple MCU rows and columns.
const width = 63, height = 47;
const data = new Uint8Array(width * height * 4);
for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
  data.set([(x * 29 + y * 17) % 256, (x * 13 + y * 31) % 256, (x * 47 + y * 7) % 256, 255], (y * width + x) * 4);
}
const image: RgbaImage = { width, height, data, format: "raw", space: "srgb", channels: 3, depth: "uchar", density: 72, hasAlpha: false };

it.each(cases)("matches native JPEG pixels at quality $quality, sampling $sampling", async ({ quality, sampling, sha256 }) => {
  const options = { quality, samplingFactor: sampling };
  const buffered = encodeJpegImage(image, options);
  const pixels = await sharp(buffered).ensureAlpha().raw().toBuffer();
  expect(createHash("sha256").update(pixels).digest("hex")).toBe(sha256);

  const borrowed = new Uint8Array(4096);
  const storage = {
    allocate: vi.fn(() => { throw new Error("unexpected allocation"); }),
    write: vi.fn(async () => { throw new Error("unexpected write"); }),
    read: vi.fn(async (position: number, length: number) => {
      expect(length).toBeLessThanOrEqual(4096);
      borrowed.fill(37);
      borrowed.set(data.subarray(position - 8, position - 8 + length));
      return borrowed.subarray(0, length);
    })
  };
  const chunks: Uint8Array[] = [];
  for await (const chunk of encodeJpegFromStorage({ ...image, position: 8 }, storage, new AbortController().signal, options)) {
    expect(chunk.length).toBeLessThanOrEqual(4096);
    chunks.push(chunk);
  }
  expect(Buffer.concat(chunks)).toEqual(Buffer.from(buffered));
  expect(storage.allocate).not.toHaveBeenCalled();
  expect(storage.write).not.toHaveBeenCalled();
});
