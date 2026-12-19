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

// RFC 6386: decode the initial uniform-probability keyframe header bits.
function filterHeader(webp: Uint8Array) {
  const data = parseRiff(webp).find(chunk => chunk.fourCC === "VP8 ")!.data.subarray(10);
  let range = 255, value = (data[0]! << 8) | data[1]!, bit = 16;
  function literal(count: number) {
    let result = 0;
    for (let i = 0; i < count; i++) {
      const split = 1 + ((range - 1) >> 1), one = value >= (split << 8);
      result = (result << 1) | Number(one);
      if (one) { value -= split << 8; range -= split; } else range = split;
      while (range < 128) {
        range <<= 1;
        value = (value << 1) | ((data[bit >> 3]! >> (7 - (bit & 7))) & 1);
        bit++;
      }
    }
    return result;
  }
  expect(literal(4)).toBe(0); // color space, clamp, segmentation, normal filter
  return { level: literal(6), sharpness: literal(3) };
}

it.each([false, true])("signals sharpness and changes block-edge pixels with alpha=%s", async alpha => {
  const image = blocks(alpha), pixels: Buffer[] = [], levels: number[] = [];
  for (const filterSharpness of [0, 7]) {
    const options = { format: "webp" as const, lossless: false, quality: 45, segments: 1, filterSharpness };
    const encoded = encodeImage(image, options).data;
    const header = filterHeader(encoded);
    expect(header.sharpness).toBe(filterSharpness);
    levels.push(header.level);
    pixels.push(await nativeSharp(encoded).ensureAlpha().raw().toBuffer());
    expect(sharp(image.data, { raw: { width: image.width, height: image.height, channels: 4 } }).webp(options).toBufferSync()).toEqual(encoded);
    const chunks: Uint8Array[] = [];
    for await (const chunk of encodeWebpFromStorage({ ...image, position: 19 }, {
      allocate() { throw new Error("unexpected allocation"); },
      async write() { throw new Error("unexpected write"); },
      async read(offset, length) { return image.data.subarray(offset - 19, offset - 19 + length); }
    }, new AbortController().signal, options)) chunks.push(chunk);
    expect(Buffer.concat(chunks)).toEqual(Buffer.from(encoded));
  }
  expect(levels[0]).toBeGreaterThan(0);
  expect(levels[1]).toBe(levels[0]);
  const boundary = (data: Uint8Array) => data.filter((_, i) => i % 4 !== 3 && [15, 16].includes(Math.floor(i / 4) % image.width));
  expect(boundary(pixels[1]!)).not.toEqual(boundary(pixels[0]!));
  for (const data of pixels) expect(data.filter((_, i) => i % 4 === 3)).toEqual(Buffer.from(image.data.filter((_, i) => i % 4 === 3)));
});

it("defaults to zero and leaves lossless output unchanged", () => {
  const image = blocks(false), options = { format: "webp" as const, quality: 45 };
  expect(encodeImage(image, { ...options, filterSharpness: 0 }).data).toEqual(encodeImage(image, options).data);
  expect(encodeImage(image, { ...options, lossless: true, filterSharpness: 7 }).data).toEqual(encodeImage(image, { ...options, lossless: true }).data);
});

it.each([-1, 8, 1.5, NaN])("rejects invalid filter sharpness %s", filterSharpness => {
  expect(() => encodeImage(blocks(false), { format: "webp", lossless: false, filterSharpness })).toThrow("filter sharpness");
});

it("cancels retained encoding during reads without producing output", async () => {
  const image = blocks(false), controller = new AbortController();
  const stream = encodeWebpFromStorage({ ...image, position: 0 }, {
    allocate() { throw new Error("unexpected allocation"); },
    async write() { throw new Error("unexpected write"); },
    async read(offset, length) {
      expect(length).toBeLessThanOrEqual(4096);
      controller.abort(new Error("cancelled"));
      return image.data.subarray(offset, offset + length);
    }
  }, controller.signal, { lossless: false, filterSharpness: 7 });
  await expect(stream.next()).rejects.toThrow("cancelled");
});
