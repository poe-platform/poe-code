import { expect, it, vi } from "vitest";
import { encodeVP8 } from "./codecs/webp-vp8/encoder.js";
import { BoolEncoder } from "./codecs/webp-vp8/bool-encoder.js";
import nativeSharp from "sharp";
import sharp, { encodeImage, type RgbaImage } from "./index.js";
import { encodeWebpFromStorage } from "./codecs/webp-storage.js";

function blocks(alpha: boolean): RgbaImage {
  const width = 80, height = 61, data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const value = (x * 13 + y * 7 + x * y % 37) % 256;
    data.set([value, value, value, alpha ? (x * 7 + y * 11) % 256 : 255], (y * width + x) * 4);
  }
  return { width, height, data, channels: 4, depth: "uchar", space: "srgb", hasAlpha: alpha, density: 72 };
}

it.each([false, true])("changes reconstructed pixels under partition pressure with alpha=%s", async alpha => {
  const image = blocks(alpha);
  const pixels: Buffer[] = [];
  for (const partitionLimit of [0, 100]) {
    const options = { format: "webp" as const, lossless: false, quality: 45, partitionLimit };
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
  expect(pixels[1]).not.toEqual(pixels[0]);
  for (const data of pixels) expect(data.filter((_, i) => i % 4 === 3)).toEqual(Buffer.from(image.data.filter((_, i) => i % 4 === 3)));
});

it("keeps the default partition pressure and lossless output", () => {
  const image = blocks(false), options = { format: "webp" as const, lossless: false, quality: 45 };
  expect(encodeImage(image, { ...options, partitionLimit: 0 }).data).toEqual(encodeImage(image, options).data);
  expect(encodeImage(image, { ...options, lossless: true, partitionLimit: 100 }).data).toEqual(encodeImage(image, { ...options, lossless: true, partitionLimit: 0 }).data);
});

it.each([-1, 101, 1.5, NaN])("rejects invalid partition limit %s", partitionLimit => {
  expect(() => encodeImage(blocks(false), { format: "webp", lossless: false, partitionLimit })).toThrow("partition limit");
});

it("honors cancellation before reading retained pixels", async () => {
  const image = blocks(false), controller = new AbortController();
  controller.abort(new Error("cancelled"));
  const output = encodeWebpFromStorage({ ...image, position: 0 }, {
    allocate() { throw new Error("unexpected allocation"); },
    async write() { throw new Error("unexpected write"); },
    async read() { throw new Error("unexpected read"); }
  }, controller.signal, { lossless: false, partitionLimit: 100 });
  await expect(output.next()).rejects.toThrow("cancelled");
});

it("reduces 4x4 mode headers without changing the token partition count", () => {
  const bits = vi.spyOn(BoolEncoder.prototype, "writeBit");
  const literals = vi.spyOn(BoolEncoder.prototype, "writeLiteral");
  try {
    const counts: number[] = [];
    for (const partitionLimit of [0, 90, 99, 100]) {
      bits.mockClear();
      literals.mockClear();
      encodeVP8(blocks(false), { quality: 70, effort: 0, segments: 1, partitionLimit });
      const header = bits.mock.contexts[0];
      counts.push(bits.mock.calls.filter(([probability, bit], index) => bits.mock.contexts[index] === header && probability === 145 && bit === 0).length);
      expect(literals.mock.calls.filter(([, width]) => width === 2)).toEqual([[0, 2]]);
    }
    expect(counts[0]).toBeGreaterThan(0);
    expect(counts[1]).toBe(counts[0]);
    expect(counts.slice(2)).toEqual([0, 0]);
  } finally {
    bits.mockRestore();
    literals.mockRestore();
  }
});
