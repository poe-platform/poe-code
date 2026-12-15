import {afterEach, expect, it, vi} from "vitest";
import {encodeStoredImage, type StoredRawImage} from "./raw-output.js";

afterEach(() => vi.restoreAllMocks());

it.each([8, 16] as const)("uses bounded task turns in the published %i-bit PNG encoder", async depth => {
  const width = 1, height = 10000, data = new Uint8Array(width * height * 4 * depth / 8);
  const storage = {
    allocate: vi.fn(), write: vi.fn(),
    read: vi.fn(async (offset: number, length: number) => data.subarray(offset, offset + length))
  };
  const image: StoredRawImage = {
    position: 0, width, height, format: "raw", channels: 4, space: "srgb", hasAlpha: true,
    depth: depth === 16 ? "ushort" : "uchar", bitsPerSample: depth, density: 72,
    ...(depth === 16 ? {storedData16: {position: 0, length: width * height * 4}} : {})
  };
  vi.spyOn(Date, "now").mockReturnValue(0);
  vi.spyOn(performance, "now").mockReturnValue(0);
  const turns = vi.spyOn(globalThis, "setImmediate");
  const iterator = encodeStoredImage(image, storage, new AbortController().signal,
    {format: "png", pngColorType: 6, pngBitDepth: depth});
  let next = await iterator.next();
  while (!next.done) next = await iterator.next();
  expect(next.value).toMatchObject({format: "png", width, height, channels: 4});
  expect(storage.read).toHaveBeenCalledTimes(height);
  expect(turns).toHaveBeenCalledTimes(1 + Math.floor(data.length / 16384));
});
