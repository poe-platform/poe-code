import { expect, it, vi } from "vitest";
import { decodeImage, decodeImageToStorage, readImageMetadata, readImageMetadataFromSource } from "./index.js";
import fixture from "./fixtures/sun-rle-gray.json";

// ImageMagick 7.1.2-35 Q16-HDRI recording; runs cross the row boundary.
const input = Buffer.from(fixture.case.files["/in.sun"], "hex");
const expected = new Uint8Array(Buffer.from(fixture.expectedRGBA, "hex"));
const source = (bytes: Uint8Array) => ({ size: bytes.length, read: vi.fn(async (position: number, length: number) => bytes.subarray(position, position + length)) });

it("decodes recorded Sun RLE grayscale and reports grayscale metadata", async () => {
  expect(fixture.native).toEqual([0, fixture.expectedRGBA, ""]);
  expect(decodeImage(input).data).toEqual(expected);
  const data = new Uint8Array(expected.length), signal = new AbortController().signal;
  const storage = { allocate: vi.fn(() => 0), read: vi.fn(async () => data), write: vi.fn(async (position: number, bytes: Uint8Array) => { data.set(bytes, position); }) };
  await decodeImageToStorage(source(input), storage, signal);
  expect(data).toEqual(expected);
  const metadata = readImageMetadata(input);
  expect(metadata).toMatchObject({ format: "sun", width: 8, height: 2, channels: 1, space: "b-w", bitsPerSample: 8, hasAlpha: false });
  expect(await readImageMetadataFromSource(source(input), signal)).toEqual(metadata);
});

function raster(width: number, height: number, payload: number[]) {
  const bytes = Buffer.concat([input.subarray(0, 32), Buffer.from(payload)]);
  bytes.writeUInt32BE(width, 4); bytes.writeUInt32BE(height, 8); bytes.writeUInt32BE(payload.length, 16);
  return bytes;
}

it("bounds wide rows, decodes escaped bytes across source chunks and skips padding", async () => {
  const width = 4097, stride = width + 1, samples = Array<number>(stride * 2).fill(72);
  samples[4095] = 128; samples[stride - 1] = 17; samples[samples.length - 1] = 33;
  const bytes = raster(width, 2, samples.flatMap(value => value === 128 ? [128, 0] : [value]));
  const expected = Uint8Array.from(samples.flatMap((value, index) => index % stride === width ? [] : [value, value, value, 255]));
  expect(decodeImage(bytes).data).toEqual(expected);
  const retained = source(bytes), scratch = new Uint8Array(4096), data = new Uint8Array(expected.length);
  retained.read.mockImplementation(async (position, length) => {
    scratch.fill(0); scratch.set(bytes.subarray(position, position + length)); return scratch.subarray(0, length);
  });
  const storage = { allocate: vi.fn(() => 0), read: vi.fn(async () => data), write: vi.fn(async (position: number, chunk: Uint8Array) => { data.set(chunk, position); }) };
  const controller = new AbortController();
  await decodeImageToStorage(retained, storage, controller.signal);
  expect(data).toEqual(expected);
  expect(Math.max(...retained.read.mock.calls.map(([, length]) => length))).toBeLessThanOrEqual(4096);
  expect(Math.max(...storage.write.mock.calls.map(([, chunk]) => chunk.length))).toBeLessThanOrEqual(4096);
  storage.write.mockClear();
  storage.write.mockImplementation(async () => { controller.abort(new Error("cancelled")); });
  await expect(decodeImageToStorage(retained, storage, controller.signal)).rejects.toThrow("cancelled");
  expect(storage.write).toHaveBeenCalledTimes(1);
});

it("decodes maximum-length runs across output chunks and row padding", () => {
  const bytes = raster(1025, 2, [...Array<number[]>(8).fill([128, 255, 72]).flat(), 128, 3, 72]);
  expect(decodeImage(bytes).data).toEqual(Uint8Array.from(Array<number[]>(2050).fill([72, 72, 72, 255]).flat()));
});

it.each([
  ["missing escape count", raster(2, 1, [128])],
  ["missing run value", raster(2, 1, [128, 1])],
  ["short decoded raster", raster(2, 1, [72])],
  ["oversized run", raster(2, 1, [128, 2, 72])],
  ["truncated declared payload", input.subarray(0, -1)],
] as const)("rejects %s in both decoders", async (_name, bytes) => {
  expect(() => decodeImage(bytes)).toThrow(/SUN/);
  const storage = { allocate: () => 0, read: async () => new Uint8Array(), write: async () => {} };
  await expect(decodeImageToStorage(source(bytes), storage, new AbortController().signal)).rejects.toThrow(/SUN/);
});

it("does not consume bytes beyond the declared compressed payload", async () => {
  const bytes = Buffer.from(input); bytes.writeUInt32BE(2, 16);
  expect(() => decodeImage(bytes)).toThrow("Truncated SUN");
  const storage = { allocate: () => 0, read: async () => new Uint8Array(), write: async () => {} };
  await expect(decodeImageToStorage(source(bytes), storage, new AbortController().signal)).rejects.toThrow("Truncated SUN");
});

it("checks pixel and storage ceilings before decoding and honors pre-cancellation", async () => {
  const retained = source(input), signal = new AbortController().signal;
  const storage = { allocate: vi.fn(() => { throw new Error("storage quota"); }), read: vi.fn(async () => new Uint8Array()), write: vi.fn(async () => {}) };
  expect(() => decodeImage(input, { limitInputPixels: 15 })).toThrow("pixel limit");
  await expect(decodeImageToStorage(retained, storage, signal, { limitInputPixels: 15 })).rejects.toThrow("pixel limit");
  await expect(readImageMetadataFromSource(retained, signal, { limitInputPixels: 15 })).rejects.toThrow("pixel limit");
  expect(storage.allocate).not.toHaveBeenCalled();
  await expect(decodeImageToStorage(retained, storage, signal)).rejects.toThrow("storage quota");
  expect(storage.allocate).toHaveBeenCalledWith(64);
  expect(retained.read.mock.calls.every(([position]) => position === 0)).toBe(true);
  expect(storage.write).not.toHaveBeenCalled();
  const controller = new AbortController(); controller.abort(new Error("cancelled"));
  expect(() => decodeImage(input, { signal: controller.signal })).toThrow("cancelled");
  retained.read.mockClear();
  await expect(decodeImageToStorage(retained, storage, controller.signal)).rejects.toThrow("cancelled");
  expect(retained.read).not.toHaveBeenCalled();
});

it("rejects short retained reads and cancellation during a read", async () => {
  const retained = source(input), controller = new AbortController();
  const storage = { allocate: () => 0, read: async () => new Uint8Array(), write: vi.fn(async () => {}) };
  retained.read.mockImplementation(async (position, length) => input.subarray(position, position + length - Number(position > 0)));
  await expect(decodeImageToStorage(retained, storage, controller.signal)).rejects.toThrow("Truncated SUN source");
  retained.read.mockImplementation(async (position, length) => {
    if (position > 0) controller.abort(new Error("cancelled"));
    return input.subarray(position, position + length);
  });
  await expect(decodeImageToStorage(retained, storage, controller.signal)).rejects.toThrow("cancelled");
  expect(storage.write).not.toHaveBeenCalled();
});
