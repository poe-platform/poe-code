import { expect, it } from "vitest";
import nativeSharp from "sharp";
import { parseRiff } from "@stacksjs/ts-webp";
import sharp, { encodeImage, type RgbaImage } from "./index.js";
import { encodeWebpFromStorage } from "./codecs/webp-storage.js";

function blocks(alpha: boolean): RgbaImage {
  const width = 32, height = 32, data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const value = 30 + x * 2 + (y % 16 < 8 ? 15 : 0);
    data.set([value, value, value, alpha ? (x * 7 + y * 11) % 256 : 255], (y * width + x) * 4);
  }
  return { width, height, data, channels: 4, depth: "uchar", space: "srgb", hasAlpha: alpha, density: 72 };
}

it.each([false, true])("selects simple and normal loop filtering with alpha=%s", async alpha => {
  const image = blocks(alpha), pixels: Buffer[] = [];
  for (const filterType of [0, 1] as const) {
    const options = { format: "webp" as const, lossless: false, quality: 45, segments: 1, filterType };
    const encoded = encodeImage(image, options).data;
    const vp8 = parseRiff(encoded).find(chunk => chunk.fourCC === "VP8 ")!.data;
    // The first four equiprobable bits are color space, clamping, segmentation,
    // then simple_filter. No segmentation means the filter flag is the fourth bit.
    expect(vp8[10]! >>> 4).toBe(filterType === 0 ? 1 : 0);
    pixels.push(await nativeSharp(encoded).ensureAlpha().raw().toBuffer());
    expect(sharp(image.data, { raw: { width: image.width, height: image.height, channels: 4 } }).webp(options).toBufferSync()).toEqual(encoded);
    const chunks: Uint8Array[] = [], controller = new AbortController();
    const storage = {
      allocate() { throw new Error("unexpected allocation"); },
      async write() { throw new Error("unexpected write"); },
      async read(offset: number, length: number) { return image.data.subarray(offset - 19, offset - 19 + length); }
    };
    for await (const chunk of encodeWebpFromStorage({ ...image, position: 19 }, storage, controller.signal, options)) chunks.push(chunk);
    expect(Buffer.concat(chunks)).toEqual(Buffer.from(encoded));
    controller.abort(new Error("cancelled"));
    await expect(encodeWebpFromStorage({ ...image, position: 19 }, storage, controller.signal, options).next()).rejects.toThrow("cancelled");
  }
  const boundary = (data: Uint8Array) => data.filter((_, i) => i % 4 !== 3 && [15, 16].includes(Math.floor(i / 4) % image.width));
  expect(boundary(pixels[1]!)).not.toEqual(boundary(pixels[0]!));
  for (const data of pixels) expect(data.filter((_, i) => i % 4 === 3)).toEqual(Buffer.from(image.data.filter((_, i) => i % 4 === 3)));
});

it("defaults to normal filtering and leaves lossless output unchanged", () => {
  const image = blocks(false), options = { format: "webp" as const, lossless: false, quality: 45 };
  expect(encodeImage(image, { ...options, filterType: 1 }).data).toEqual(encodeImage(image, options).data);
  expect(encodeImage(image, { ...options, lossless: true, filterType: 0 }).data).toEqual(encodeImage(image, { ...options, lossless: true, filterType: 1 }).data);
});
