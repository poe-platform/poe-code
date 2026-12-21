import { expect, it } from "vitest";
import { decodeNetpbmImage, decodeTiffImage, encodeTiffImage } from "./codecs/netpbm.js";
import { decodeTiffToStorage } from "./codecs/tiff-input-storage.js";
import fixture from "./fixtures/tiff/cmyk-rgb-precision.json";

const pam = decodeNetpbmImage(Buffer.from(fixture.pam, "base64"));
const native = Buffer.from(fixture.rgba16, "base64");
const nativeSamples = Array.from({ length: native.length / 2 }, (_, i) => native.readUInt16BE(i * 2));

it.each([
  { width: 511, compression: "original" },
  ...[511, 513, 1025].flatMap(width =>
    (["none", "lzw", "deflate"] as const).map(compression => ({ width, compression }))),
] as const)("preserves fractional CMYK TIFF RGB at width=$width, compression=$compression", async ({ width, compression }) => {
  const repeat = <T extends Uint8Array | Float64Array>(samples: T) =>
    Array.from({ length: width * 4 }, (_, i) => samples[i % samples.length]!);
  const image = { ...pam, width, data: Uint8Array.from(repeat(pam.data)),
    hueSamples: Float64Array.from(repeat(pam.hueSamples!)) };
  const bytes = compression === "original" ? Buffer.from(fixture.tiff, "base64")
    : encodeTiffImage(image, { tiffCompression: compression, tiffIntegerDepth: 8 });
  const expected = Array.from({ length: width * 4 }, (_, i) => nativeSamples[i % nativeSamples.length]!);
  const decoded = decodeTiffImage(bytes);
  expect(decoded).toMatchObject({ width, height: 1, space: "cmyk", depth: "uchar", bitsPerSample: 8, channels: 5, hasAlpha: true });
  expect(decoded.evaluateSamples).toBeDefined();
  expect(Array.from(decoded.evaluateSamples!, value => Math.round(Math.fround(value * 257)))).toEqual(expected);
  expect(decoded.data).toEqual(image.data);
  expect(decoded.hueSamples).toEqual(image.hueSamples);

  const memory = new Uint8Array(width * 128 + 65536);
  let allocated = 0;
  const stored = await decodeTiffToStorage({
    size: bytes.length,
    async read(position, length) {
      expect(length).toBeLessThanOrEqual(16384);
      return bytes.slice(position, position + length);
    },
  }, {
    allocate(length) { const position = allocated; allocated += length; return position; },
    async read(position, length) {
      expect(length).toBeLessThanOrEqual(16384);
      return memory.slice(position, position + length);
    },
    async write(position, data) {
      expect(data.length).toBeLessThanOrEqual(16384);
      memory.set(data, position);
    },
  }, new AbortController().signal);
  expect(stored).toMatchObject({ width, height: 1, space: "cmyk", depth: "uchar", bitsPerSample: 8, channels: 5, hasAlpha: true });
  expect(stored.storedEvaluateSamples).toBeDefined();
  const samples = new Float64Array(memory.slice(stored.storedEvaluateSamples!, stored.storedEvaluateSamples! + width * 32).buffer);
  expect(samples).toEqual(decoded.evaluateSamples);
  expect(Array.from(samples, value => Math.round(Math.fround(value * 257)))).toEqual(expected);
  expect(memory.slice(stored.position, stored.position + width * 4)).toEqual(image.data);
  expect(new Float64Array(memory.slice(stored.storedHueSamples!, stored.storedHueSamples! + width * 32).buffer)).toEqual(image.hueSamples);
});
