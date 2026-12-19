import { expect, it, vi } from "vitest";
import nativeSharp from "sharp";
import sharp, { encodeImage, type RgbaImage } from "./index.js";
import { encodeWebpFromStorage } from "./codecs/webp-storage.js";

function detail(alpha: boolean): RgbaImage {
  const width = 80, height = 61;
  const data = Uint8Array.from({ length: width * height * 4 }, (_, i) => i % 4 === 3 ? (alpha ? i * 11 % 256 : 255) : (i * 37 + Math.floor(i / (width * 4)) * 17) % 256);
  return { width, height, data, channels: 4, depth: "uchar", space: "srgb", hasAlpha: alpha, density: 72 };
}

it.each([false, true])("dithers chroma without changing alpha=%s, dimensions or storage semantics", async alpha => {
  const image = detail(alpha), decoded: Buffer[] = [];
  for (const preprocessing of [0, 2]) {
    const options = { format: "webp" as const, lossless: false, quality: 45, preprocessing };
    const encoded = encodeImage(image, options).data;
    const { data, info } = await nativeSharp(encoded).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    expect(info).toMatchObject({ width: image.width, height: image.height, channels: 4 });
    expect(data.filter((_, i) => i % 4 === 3)).toEqual(Buffer.from(image.data.filter((_, i) => i % 4 === 3)));
    decoded.push(data);
    expect(encodeImage(image, options).data).toEqual(encoded);
    expect(sharp(image.data, { raw: { width: image.width, height: image.height, channels: 4 } }).webp(options).toBufferSync()).toEqual(encoded);
    const chunks: Uint8Array[] = [];
    for await (const chunk of encodeWebpFromStorage({ ...image, position: 19 }, {
      allocate() { throw new Error("unexpected allocation"); },
      async write() { throw new Error("unexpected write"); },
      async read(offset, length) { return image.data.subarray(offset - 19, offset - 19 + length); }
    }, new AbortController().signal, options)) chunks.push(chunk);
    expect(Buffer.concat(chunks)).toEqual(Buffer.from(encoded));
  }
  const chroma = (data: Uint8Array) => Array.from({ length: image.width * image.height }, (_, i) => data[i * 4]! - data[i * 4 + 2]!);
  expect(chroma(decoded[1]!)).not.toEqual(chroma(decoded[0]!));
});

it("preserves defaults, lossless encoding and sharp YUV precedence", () => {
  const image = detail(false), options = { format: "webp" as const, lossless: false, quality: 45 };
  expect(encodeImage(image, { ...options, preprocessing: 0 }).data).toEqual(encodeImage(image, options).data);
  expect(encodeImage(image, { ...options, lossless: true, preprocessing: 2 }).data).toEqual(encodeImage(image, { ...options, lossless: true }).data);
  const sharp = encodeImage(image, { ...options, smartSubsample: true }).data;
  expect(encodeImage(image, { ...options, preprocessing: 4 }).data).toEqual(sharp);
  expect(encodeImage(image, { ...options, preprocessing: 6 }).data).toEqual(sharp);
  expect(encodeImage(image, { ...options, preprocessing: 2, smartSubsample: true }).data).toEqual(sharp);
});

it.each([-1, 8, 1.5, NaN])("rejects invalid preprocessing %s", preprocessing => {
  expect(() => encodeImage(detail(false), { format: "webp", lossless: false, preprocessing })).toThrow("preprocessing");
});

it("honors cancellation before reading retained pixels", async () => {
  const read = vi.fn();
  const signal = AbortSignal.abort(new Error("cancel conversion"));
  const output = encodeWebpFromStorage({ ...detail(false), position: 0 }, { read, allocate: vi.fn(), write: vi.fn() }, signal, { lossless: false, preprocessing: 2 });
  await expect(output.next()).rejects.toThrow("cancel conversion");
  expect(read).not.toHaveBeenCalled();
});
