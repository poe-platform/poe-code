import { expect, it, vi } from "vitest";
import type { RgbaImage } from "../ast.js";
import { decodeImage } from "../index.js";
import { encodePcxFromStorage, encodePcxImage } from "./pcx-output.js";
import type { ImageByteStorage } from "./png-storage.js";

for (const width of [1, 7, 8, 65, 129, 1023, 1024, 1025, 32769]) {
  it(`packs monochrome rows across bounded borrowed reads at width ${width}`, async () => {
    const height = 2, data = Uint8Array.from({ length: width * height * 4 }, (_, i) => i % 4 === 3 || Math.floor(i / 4) % 3 === 0 ? 255 : 0);
    const image: RgbaImage = { width, height, data, format: "raw", space: "srgb", channels: 3, hasAlpha: false, depth: "uchar", density: 0 };
    const bytes = encodePcxImage(image, { format: "pcx" });
    expect(bytes[3]).toBe(1);
    expect(bytes[65]).toBe(1);
    expect(decodeImage(bytes).data).toEqual(data);
    const borrowed = new Uint8Array(4096), storage: ImageByteStorage = {
      allocate() { throw new Error("unexpected allocation"); },
      async write() { throw new Error("unexpected write"); },
      async read(position, length) {
        expect(length).toBeLessThanOrEqual(4096);
        borrowed.fill(0); borrowed.set(data.subarray(position - 31, position - 31 + length));
        return borrowed.subarray(0, length);
      }
    };
    const chunks: Uint8Array[] = [];
    for await (const chunk of encodePcxFromStorage({ ...image, position: 31 }, storage, new AbortController().signal, { format: "pcx" })) {
      expect(chunk.length).toBeLessThanOrEqual(4096);
      chunks.push(chunk);
    }
    expect(new Uint8Array(Buffer.concat(chunks))).toEqual(bytes);
  });
}

it.each([false, true])("preserves RGB and alpha when the raster is not opaque bilevel (alpha=%s)", alpha => {
  const width = 1025, data = new Uint8Array(width * 4);
  for (let i = 0; i < data.length; i += 4) data[i + 3] = alpha ? 128 : 255;
  // A non-bilevel pixel in the final read must prevent monochrome output.
  if (!alpha) data[data.length - 3] = 127;
  const image: RgbaImage = { width, height: 1, data, format: "raw", space: "srgb", channels: alpha ? 4 : 3, hasAlpha: alpha, depth: "uchar", density: 0 };
  const bytes = encodePcxImage(image, { format: "pcx" });
  expect(bytes[3]).toBe(8);
  expect(bytes[65]).toBe(alpha ? 4 : 3);
  expect(decodeImage(bytes).data).toEqual(data);
});

it("checks short reads, cancellation, and storage limits while selecting the bilevel layout", async () => {
  const image = { position: 17, width: 1, height: 1, format: "raw" as const, space: "srgb" as const, channels: 3 as const, hasAlpha: false, depth: "uchar" as const, density: 0 };
  const read = vi.fn(async () => new Uint8Array(3)), storage: ImageByteStorage = { read, allocate: () => 0, async write() {} };
  const controller = new AbortController(), options = { format: "pcx" as const };
  await expect(encodePcxFromStorage(image, storage, controller.signal, options).next()).rejects.toThrow("Truncated PCX");
  const limit = new Error("storage budget");
  read.mockRejectedValueOnce(limit);
  await expect(encodePcxFromStorage(image, storage, controller.signal, options).next()).rejects.toBe(limit);
  const cancelled = new Error("cancelled");
  read.mockImplementationOnce(async () => { controller.abort(cancelled); return Uint8Array.of(0, 0, 0, 255); });
  await expect(encodePcxFromStorage(image, storage, controller.signal, options).next()).rejects.toBe(cancelled);
  read.mockClear();
  await expect(encodePcxFromStorage(image, storage, controller.signal, options).next()).rejects.toBe(cancelled);
  expect(read).not.toHaveBeenCalled();
});

it("honors cancellation during bilevel output after the header", async () => {
  const image = { position: 0, width: 1, height: 1, format: "raw" as const, space: "srgb" as const, channels: 3 as const, hasAlpha: false, depth: "uchar" as const, density: 0 };
  const controller = new AbortController(), read = vi.fn(async () => Uint8Array.of(0, 0, 0, 255));
  const stream = encodePcxFromStorage(image, { read, allocate: () => 0, async write() {} }, controller.signal, { format: "pcx" });
  expect((await stream.next()).value).toHaveLength(128);
  const cancelled = new Error("cancelled during output");
  read.mockImplementationOnce(async () => { controller.abort(cancelled); return Uint8Array.of(0, 0, 0, 255); });
  await expect(stream.next()).rejects.toBe(cancelled);
});
