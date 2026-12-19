import { expect, it, vi } from "vitest";
import nativeSharp from "sharp";
import sharp, { encodeImage, type RgbaImage } from "./index.js";
import { encodeWebpFromStorage } from "./codecs/webp-storage.js";
import { encodeVP8 } from "./codecs/webp-vp8/encoder.js";
import { BoolEncoder } from "./codecs/webp-vp8/bool-encoder.js";

function detail(alpha = false): RgbaImage {
  const width = 80, height = 61, data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++)
    data.set([(x * 17 + y * 3) % 256, (x * 5 + y * 19) % 256, (x * 11 + y * 7) % 256, alpha ? (x * 7 + y * 11) % 256 : 255], (y * width + x) * 4);
  return { width, height, data, channels: 4, depth: "uchar", space: "srgb", hasAlpha: alpha, density: 72 };
}

it("reduces scratch allocation and coding work without a second encoding pass", () => {
  const image = detail(), allocations: number[][] = [], work: number[] = [];
  const NativeUint8Array = Uint8Array;
  const write = vi.spyOn(BoolEncoder.prototype, "writeBit");
  try {
    for (const lowMemory of [false, true]) {
      const sizes: number[] = [];
      vi.stubGlobal("Uint8Array", new Proxy(NativeUint8Array, {
        construct(target, args) {
          if (typeof args[0] === "number") sizes.push(args[0]);
          return Reflect.construct(target, args);
        }
      }));
      write.mockClear();
      encodeVP8(image, { quality: 70, effort: 4, lowMemory });
      allocations.push(sizes);
      work.push(write.mock.calls.length);
      vi.unstubAllGlobals();
    }
  } finally { vi.unstubAllGlobals(); write.mockRestore(); }
  // Padded source luma is still needed; full-frame reconstruction is not.
  expect(allocations[1]!.filter(size => size === 80 * 64)).toHaveLength(1);
  expect(allocations[1]!.reduce((a, b) => a + b, 0)).toBeLessThan(allocations[0]!.reduce((a, b) => a + b, 0));
  expect(work[1]).toBeLessThan(work[0]! * 0.6);
});

it.each([false, true])("preserves decoded pixels and alpha across low-memory paths (alpha=%s)", async alpha => {
  const image = detail(alpha);
  for (const smartSubsample of [false, true]) {
    const options = { format: "webp" as const, lossless: false, quality: 45, smartSubsample };
    const baseline = encodeImage(image, options).data;
    const encoded = encodeImage(image, { ...options, lowMemory: true }).data;
    expect(encoded).not.toEqual(baseline);
    expect(encodeImage(image, { ...options, lowMemory: false }).data).toEqual(baseline);
    const decoded = await nativeSharp(encoded).ensureAlpha().raw().toBuffer();
    expect(decoded).toEqual(await nativeSharp(baseline).ensureAlpha().raw().toBuffer());
    expect(decoded.filter((_, i) => i % 4 === 3)).toEqual(Buffer.from(image.data.filter((_, i) => i % 4 === 3)));
    expect(sharp(image.data, { raw: { width: image.width, height: image.height, channels: 4 } }).webp({ ...options, lowMemory: true }).toBufferSync()).toEqual(encoded);
    const chunks: Uint8Array[] = [], controller = new AbortController();
    const storage = {
      allocate() { throw new Error("unexpected allocation"); },
      async write() { throw new Error("unexpected write"); },
      async read(offset: number, length: number) { return image.data.subarray(offset - 19, offset - 19 + length); }
    };
    for await (const chunk of encodeWebpFromStorage({ ...image, position: 19 }, storage, controller.signal, { ...options, lowMemory: true })) chunks.push(chunk);
    expect(Buffer.concat(chunks)).toEqual(Buffer.from(encoded));
    controller.abort(new Error("cancelled"));
    await expect(encodeWebpFromStorage({ ...image, position: 19 }, storage, controller.signal, { ...options, lowMemory: true }).next()).rejects.toThrow("cancelled");
  }
});

it("leaves lossless output unchanged", () => {
  const image = detail(), options = { format: "webp" as const, lossless: true };
  expect(encodeImage(image, { ...options, lowMemory: true }).data).toEqual(encodeImage(image, options).data);
});
