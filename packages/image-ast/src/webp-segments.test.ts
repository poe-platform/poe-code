import { expect, it } from "vitest";
import nativeSharp from "sharp";
import { parseRiff } from "@stacksjs/ts-webp";
import sharp, { encodeImage, type RgbaImage } from "./index.js";
import { encodeWebpFromStorage } from "./codecs/webp-storage.js";

function detail(alpha: boolean): RgbaImage {
  const width = 64, height = 31, data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const amplitude = [5, 30, 55, 90][x >> 4]!;
    const value = 128 + ((x + y) % 2 ? amplitude : -amplitude);
    data.set([value, value, value, alpha ? (x * 7 + y * 11) % 256 : 255], (y * width + x) * 4);
  }
  return { width, height, data, channels: 4, depth: "uchar", space: "srgb", hasAlpha: alpha, density: 72 };
}

// Read the RFC 6386 segmentation header independently of the encoder.
function segmentation(webp: Uint8Array) {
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
  expect(literal(2)).toBe(0);
  if (!literal(1)) return [];
  expect(literal(1)).toBe(1); // map update
  expect(literal(1)).toBe(1); // feature update
  expect(literal(1)).toBe(1); // absolute quantizers
  const quantizers: number[] = [];
  for (let i = 0; i < 4; i++) {
    if (literal(1)) { const q = literal(7); quantizers.push(literal(1) ? -q : q); }
  }
  return quantizers;
}

it.each([false, true])("signals spatial quantization and agrees across output paths with alpha=%s", async alpha => {
  const image = detail(alpha), decoded: Buffer[] = [];
  for (const segments of [1, 2, 3, 4]) {
    const options = { format: "webp" as const, lossless: false, quality: 45, segments };
    const encoded = encodeImage(image, options).data;
    const quantizers = segmentation(encoded);
    expect(quantizers).toHaveLength(segments === 1 ? 0 : segments);
    expect(new Set(quantizers).size).toBe(quantizers.length);
    decoded.push(await nativeSharp(encoded).ensureAlpha().raw().toBuffer());
    expect(sharp(image.data, { raw: { width: image.width, height: image.height, channels: 4 } }).webp(options).toBufferSync()).toEqual(encoded);
    const chunks: Uint8Array[] = [];
    for await (const chunk of encodeWebpFromStorage({ ...image, position: 19 }, {
      allocate() { throw new Error("unexpected allocation"); },
      async write() { throw new Error("unexpected write"); },
      async read(offset, length) { return image.data.subarray(offset - 19, offset - 19 + length); }
    }, new AbortController().signal, options)) chunks.push(chunk);
    expect(Buffer.concat(chunks)).toEqual(Buffer.from(encoded));
  }
  for (let i = 1; i < decoded.length; i++) expect(decoded[i]).not.toEqual(decoded[i - 1]);
  for (const pixels of decoded) expect(pixels.filter((_, i) => i % 4 === 3)).toEqual(Buffer.from(image.data.filter((_, i) => i % 4 === 3)));
});

it("defaults to four segments and leaves lossless output unchanged", () => {
  const image = detail(false), options = { format: "webp" as const, quality: 45, lossless: false };
  expect(encodeImage(image, { ...options, segments: 4 }).data).toEqual(encodeImage(image, options).data);
  expect(encodeImage(image, { ...options, lossless: true, segments: 1 }).data).toEqual(encodeImage(image, { ...options, lossless: true, segments: 4 }).data);
});

it.each([0, 5, 1.5, NaN])("rejects invalid segment count %s", segments => {
  expect(() => encodeImage(detail(false), { format: "webp", lossless: false, segments })).toThrow("segments");
});

it("cancels retained encoding during reads before output", async () => {
  const image = detail(false), controller = new AbortController();
  const output = encodeWebpFromStorage({ ...image, position: 0 }, {
    allocate() { throw new Error("unexpected allocation"); },
    async write() { throw new Error("unexpected write"); },
    async read(offset, length) {
      expect(length).toBeLessThanOrEqual(4096);
      controller.abort(new Error("cancelled"));
      return image.data.subarray(offset, offset + length);
    }
  }, controller.signal, { lossless: false, segments: 4 });
  await expect(output.next()).rejects.toThrow("cancelled");
});
