import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { expect, it, vi } from "vitest";
import { decodeImage, decodeImageToStorage, readImageMetadata, readImageMetadataFromSource } from "./index.js";

import cases from "./palm-indexed-cases.json";

function bitmap(depth: number, indices: number[], palette?: number[][]) {
  const width = indices.length / 2, stride = Math.ceil(width * depth / 16) * 2;
  const offset = palette ? 18 + palette.length * 4 : 16;
  const bytes = new Uint8Array(offset + stride * 2), view = new DataView(bytes.buffer);
  view.setUint16(0, width); view.setUint16(2, 2); view.setUint16(4, stride);
  // ImageMagick sets the colormap flag at low depths without writing a table.
  bytes[6] = depth < 8 || palette ? 0x40 : 0;
  bytes[8] = depth; bytes[9] = 1; bytes[13] = 255;
  if (palette) {
    view.setUint16(16, palette.length);
    palette.forEach((entry, index) => bytes.set(entry, 18 + index * 4));
  }
  indices.forEach((value, index) => {
    const x = index % width, y = Math.floor(index / width);
    bytes[offset + y * stride + Math.floor(x * depth / 8)]! |= value << (8 - depth - x * depth % 8);
  });
  return bytes;
}
const source = (bytes: Uint8Array) => ({ size: bytes.length, read: async (position: number, length: number) => bytes.subarray(position, position + length) });
const rgba = (colors: number[][]) => Uint8Array.from(colors.flatMap(color => [...color, 255]));

for (const retained of [false, true]) {
  async function decode(bytes: Uint8Array) {
    if (!retained) return decodeImage(bytes);
    const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
    const storage = new PagedStorage({ fs, cwd: "/", env: {}, signal });
    try {
      const image = await decodeImageToStorage(source(bytes), storage, signal);
      return { ...image, data: await storage.read(image.position, image.width * image.height * 4) };
    } finally { await storage.close(); await fs.destroy(); }
  }

  it.each(cases)(`decodes every pixel of the recorded $name (${retained})`, async ({ base64, grays }) => {
    const image = await decode(new Uint8Array(Buffer.from(base64, "base64")));
    expect(image).toMatchObject({ width: 16, height: 12, format: "palm" });
    expect(image.data).toEqual(rgba(grays.map(value => [value, value, value])));
  });

  it.each([2, 4])(`decodes packed %i-bit grayscale, odd widths and padded rows (${retained})`, async depth => {
    const max = (1 << depth) - 1, indices = [0, 1, max, 2, max, 0];
    const bytes = bitmap(depth, indices), image = await decode(bytes);
    expect(image).toMatchObject({ format: "palm", width: 3, height: 2, bitsPerSample: depth, hasAlpha: false });
    expect(image.data).toEqual(rgba(indices.map(index => new Array(3).fill(255 - index * 255 / max))));
    const metadata = readImageMetadata(bytes);
    expect(await readImageMetadataFromSource(source(bytes), new AbortController().signal)).toEqual(metadata);
    bytes[6] = 0;
    expect((await decode(bytes)).data).toEqual(image.data);
  });

  it(`uses explicit palette indices, including reordered and sparse entries (${retained})`, async () => {
    const bytes = bitmap(8, [7, 2, 255, 2, 7, 255], [[255, 3, 5, 9], [7, 250, 17, 40], [2, 0, 128, 255]]);
    const image = await decode(bytes);
    expect(image).toMatchObject({ width: 3, height: 2, channels: 3, space: "srgb", bitsPerSample: 8 });
    expect(image.data).toEqual(rgba([[250,17,40], [0,128,255], [3,5,9], [0,128,255], [250,17,40], [3,5,9]]));
    expect(await readImageMetadataFromSource(source(bytes), new AbortController().signal)).toEqual(readImageMetadata(bytes));
  });

  it(`uses the standard eight-bit Palm palette (${retained})`, async () => {
    const indices = [0, 5, 18, 108, 125, 214, 215, 216, 224, 225, 226, 229, 230, 255];
    expect((await decode(bitmap(8, indices))).data).toEqual(rgba([
      [255,255,255], [255,0,255], [204,255,255], [255,255,102], [255,0,0], [0,51,0],
      [17,17,17], [34,34,34], [238,238,238], [192,192,192], [128,0,0], [0,128,128], [0,0,0], [0,0,0],
    ]));
  });

  it(`rejects truncated palettes, excessive counts and missing entries (${retained})`, async () => {
    const bytes = bitmap(8, [7, 7], [[7, 1, 2, 3]]);
    for (const length of [16, 17, 20, bytes.length - 1]) await expect(decode(bytes.subarray(0, length))).rejects.toThrow();
    const count = bytes.slice(); count[16] = 1; count[17] = 1;
    await expect(decode(count)).rejects.toThrow("PALM");
    const missing = bytes.slice(); missing[22] = 8;
    await expect(decode(missing)).rejects.toThrow("PALM palette");
  });
}

it("checks indexed input limits and palette extent before allocating output", async () => {
  const bytes = bitmap(8, [7, 7], [[7, 1, 2, 3]]), signal = new AbortController().signal;
  const storage = { allocate: vi.fn(() => 0), write: vi.fn(async () => {}), read: vi.fn(async () => new Uint8Array()) };
  expect(() => decodeImage(bytes, { limitInputPixels: 1 })).toThrow("pixel limit");
  await expect(decodeImageToStorage(source(bytes), storage, signal, { limitInputPixels: 1 })).rejects.toThrow("pixel limit");
  await expect(decodeImageToStorage(source(bytes.subarray(0, -1)), storage, signal)).rejects.toThrow();
  expect(storage.allocate).not.toHaveBeenCalled();
});

it("bounds indexed palette and pixel chunks across borrowed source pages and cancels mid-read", async () => {
  const indices = Array.from({ length: 4097 * 2 }, (_, i) => i % 256);
  const bytes = bitmap(8, indices, Array.from({ length: 256 }, (_, i) => [i, i, 255 - i, i]));
  const controller = new AbortController(), scratch = new Uint8Array(4096), data = new Uint8Array(indices.length * 4);
  const read = vi.fn(async (position: number, length: number) => {
    scratch.fill(0); scratch.set(bytes.subarray(position, position + length));
    return scratch.subarray(0, length);
  });
  const storage = { allocate: vi.fn(() => 0), read: async (position: number, length: number) => data.subarray(position, position + length),
    write: vi.fn(async (position: number, chunk: Uint8Array) => { data.set(chunk, position); }) };
  await decodeImageToStorage({ size: bytes.length, read }, storage, controller.signal);
  expect(data).toEqual(rgba(indices.map(i => [i, 255 - i, i])));
  expect(Math.max(...read.mock.calls.map(([, length]) => length))).toBeLessThanOrEqual(4096);
  expect(Math.max(...storage.write.mock.calls.map(([, chunk]) => chunk.length)) + 1024).toBeLessThanOrEqual(4096);
  const reason = new Error("cancelled during indexed pixels");
  read.mockImplementation(async (position, length) => {
    if (position >= 4096) controller.abort(reason);
    return bytes.subarray(position, position + length);
  });
  await expect(decodeImageToStorage({ size: bytes.length, read }, storage, controller.signal)).rejects.toBe(reason);
});
