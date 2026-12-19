import { expect, it } from "vitest";
import nativeSharp from "sharp";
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

it.each([false, true])("filters neighboring block pixels with alpha=%s", async alpha => {
  const image = blocks(alpha);
  const pixels: Buffer[] = [];
  for (const filterStrength of [0, 100]) {
    const options = { format: "webp" as const, lossless: false, quality: 45, filterStrength };
    const encoded = encodeImage(image, options).data;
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
  const boundary = (data: Uint8Array) => data.filter((_, i) => i % 4 !== 3 && [15, 16].includes(Math.floor(i / 4) % image.width));
  expect(boundary(pixels[1]!)).not.toEqual(boundary(pixels[0]!));
  for (const data of pixels) expect(data.filter((_, i) => i % 4 === 3)).toEqual(Buffer.from(image.data.filter((_, i) => i % 4 === 3)));
});

it("keeps the default strength and lossless output", () => {
  const image = blocks(false), options = { format: "webp" as const, lossless: false, quality: 45 };
  expect(encodeImage(image, { ...options, filterStrength: 60 }).data).toEqual(encodeImage(image, options).data);
  expect(encodeImage(image, { ...options, lossless: true, filterStrength: 100 }).data).toEqual(encodeImage(image, { ...options, lossless: true, filterStrength: 0 }).data);
});

it.each([-1, 101, 1.5, NaN])("rejects invalid filter strength %s", filterStrength => {
  expect(() => encodeImage(blocks(false), { format: "webp", lossless: false, filterStrength })).toThrow("filter strength");
});

it("honors cancellation before reading retained pixels", async () => {
  const image = blocks(false), controller = new AbortController();
  controller.abort(new Error("cancelled"));
  const output = encodeWebpFromStorage({ ...image, position: 0 }, {
    allocate() { throw new Error("unexpected allocation"); },
    async write() { throw new Error("unexpected write"); },
    async read() { throw new Error("unexpected read"); }
  }, controller.signal, { lossless: false, filterStrength: 100 });
  await expect(output.next()).rejects.toThrow("cancelled");
});
