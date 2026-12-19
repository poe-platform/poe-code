import { expect, it } from "vitest";
import nativeSharp from "sharp";
import { encodeWebpImage, readWebpMetadata } from "./codecs/webp.js";
import { encodeWebpFromStorage } from "./codecs/webp-storage.js";
import type { RgbaImage } from "./ast.js";

function raster(gradient: boolean): RgbaImage {
  const width = 80, height = 61, data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    data.set(gradient ? [x * 3, y * 4, x + y, 255] :
      [(x >> 3) % 2 * 180, (y >> 3) % 2 * 210, 70, 255], (y * width + x) * 4);
  }
  return { width, height, data, channels: 4, depth: "uchar", space: "srgb", hasAlpha: false, density: 72 };
}

it.each([false, true])("compresses lossless blocks and honors gradient effort (retained=%s)", async retained => {
  for (const gradient of [false, true]) {
    const image = raster(gradient), outputs: Uint8Array[] = [];
    for (const effort of [0, 4, 6]) {
      const options = { lossless: true, effort };
      const expected = encodeWebpImage(image, options);
      let encoded = expected;
      if (retained) {
        const parts: Uint8Array[] = [];
        for await (const part of encodeWebpFromStorage({ ...image, position: 19 }, {
          allocate() { throw new Error("unexpected allocation"); },
          async write() { throw new Error("unexpected write"); },
          async read(position, length) {
            expect(length).toBeLessThanOrEqual(4096);
            return image.data.subarray(position - 19, position - 19 + length);
          }
        }, new AbortController().signal, options)) {
          expect(part.length).toBeLessThanOrEqual(4096);
          parts.push(part);
        }
        encoded = Buffer.concat(parts);
        expect(encoded).toEqual(Buffer.from(expected));
      }
      expect(await nativeSharp(encoded).ensureAlpha().raw().toBuffer()).toEqual(Buffer.from(image.data));
      if (!gradient) expect(encoded.length).toBeLessThan(image.data.length / 4);
      outputs.push(encoded);
    }
    if (gradient) expect(outputs[2]!.length).toBeLessThan(outputs[0]!.length / 2);
  }
});

it.each([0, 1, 2, 3, 4, 5, 6])("preserves color and alpha at effort %i, including predictor edges", async effort => {
  for (const width of [1, 17, 129]) {
    let random = 123456789;
    const height = 5, data = Uint8Array.from({ length: width * height * 4 }, (_, i) => {
      random ^= random << 13; random ^= random >>> 17; random ^= random << 5;
      return i % 4 === 3 && (i >>> 2) % 7 === 0 ? 0 : random & 255;
    });
    for (const exact of [false, true]) {
      const image = { ...raster(false), width, height, data, hasAlpha: true };
      const expected = data.map((value, i) => !exact && i % 4 !== 3 && data[i - i % 4 + 3] === 0 ? 0 : value);
      const encoded = encodeWebpImage(image, { effort, webpExact: exact });
      expect(new DataView(encoded.buffer).getUint32(4, true) + 8).toBe(encoded.length);
      expect(await nativeSharp(encoded).ensureAlpha().raw().toBuffer()).toEqual(Buffer.from(expected));
    }
  }
});

it("keeps frame lengths and metadata correct with compressed animation", async () => {
  const image = { ...raster(true), height: 60, pageHeight: 20, delay: [10, 20, 30], loop: 3 };
  image.data = image.data.subarray(0, image.width * image.height * 4);
  const encoded = encodeWebpImage(image, { effort: 6, density: 144, orientation: 6 });
  expect(new DataView(encoded.buffer).getUint32(4, true) + 8).toBe(encoded.length);
  expect(readWebpMetadata(encoded)).toMatchObject({ density: 144, orientation: 6 });
  const decoded = nativeSharp(encoded, { animated: true });
  expect(await decoded.metadata()).toMatchObject({ pages: 3, pageHeight: 20, loop: 3, delay: [10, 20, 30], orientation: 6 });
  expect(await decoded.ensureAlpha().raw().toBuffer()).toEqual(Buffer.from(image.data));
});

it("cancels during lossless sizing before emitting any output", async () => {
  const image = raster(false), controller = new AbortController(), reason = new Error("stop sizing");
  let reads = 0;
  const stream = encodeWebpFromStorage({ ...image, position: 0 }, {
    allocate() { throw new Error("unexpected allocation"); },
    async write() { throw new Error("unexpected write"); },
    async read(position, length) {
      if (++reads === 8) controller.abort(reason);
      return image.data.subarray(position, position + length);
    }
  }, controller.signal, { effort: 6 });
  await expect(stream.next()).rejects.toBe(reason);
  expect(reads).toBe(8);
});

it.each([-1, 7, 1.5, NaN, Infinity])("rejects invalid lossless effort %s", effort => {
  expect(() => encodeWebpImage(raster(false), { effort })).toThrow("effort");
});
