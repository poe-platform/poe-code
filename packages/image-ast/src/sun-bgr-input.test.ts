import { expect, it, vi } from "vitest";
import { decodeImage, decodeImageToStorage, readImageMetadata, readImageMetadataFromSource } from "./index.js";
import fixture from "./fixtures/sun-bgr.json";

const input = Buffer.from(fixture.case.files["/in.sun"], "hex");
const expected = Buffer.from(fixture.expectedRGBA, "hex");
const source = (bytes: Uint8Array) => ({ size: bytes.length, read: vi.fn(async (position: number, length: number) => bytes.subarray(position, position + length)) });

it("reads the recorded type-1 BGR raster and metadata", async () => {
  expect(fixture.native).toEqual([0, fixture.expectedRGBA, ""]);
  expect(decodeImage(input).data).toEqual(new Uint8Array(expected));
  const signal = new AbortController().signal, data = new Uint8Array(expected.length);
  const storage = { allocate: vi.fn(() => 0), read: vi.fn(async () => data), write: vi.fn(async (position: number, bytes: Uint8Array) => { data.set(bytes, position); }) };
  await decodeImageToStorage(source(input), storage, signal);
  expect(data).toEqual(new Uint8Array(expected));
  const metadata = readImageMetadata(input);
  expect(metadata).toMatchObject({ format: "sun", width: 8, height: 2, channels: 3, hasAlpha: false, bitsPerSample: 8 });
  expect(await readImageMetadataFromSource(source(input), signal)).toEqual(metadata);
});

it("bounds BGR row chunks, skips odd-width padding and cancels between chunks", async () => {
  const width = 2051, stride = width * 3 + 1, bytes = Buffer.alloc(32 + stride * 2, 0xab);
  input.copy(bytes, 0, 0, 32); bytes.writeUInt32BE(width, 4); bytes.writeUInt32BE(stride * 2, 16);
  const expected = new Uint8Array(width * 2 * 4);
  for (let y = 0; y < 2; y++) for (let x = 0; x < width; x++) {
    bytes.set([x % 256, y, (x + 1) % 256], 32 + y * stride + x * 3);
    expected.set([(x + 1) % 256, y, x % 256, 255], (y * width + x) * 4);
  }
  expect(decodeImage(bytes).data).toEqual(expected);
  const retained = source(bytes), controller = new AbortController(), data = new Uint8Array(expected.length);
  const storage = { allocate: vi.fn(() => 0), read: vi.fn(async () => data), write: vi.fn(async (position: number, chunk: Uint8Array) => { data.set(chunk, position); }) };
  await decodeImageToStorage(retained, storage, controller.signal);
  expect(data).toEqual(expected);
  expect(Math.max(...retained.read.mock.calls.map(([, length]) => length))).toBeLessThanOrEqual(3072);
  expect(Math.max(...storage.write.mock.calls.map(([, chunk]) => chunk.length))).toBeLessThanOrEqual(4096);
  storage.write.mockClear();
  storage.write.mockImplementation(async () => { controller.abort(new Error("cancelled")); });
  await expect(decodeImageToStorage(retained, storage, controller.signal)).rejects.toThrow("cancelled");
  expect(storage.write).toHaveBeenCalledTimes(1);
});

it("preserves pixel limits, storage quotas and truncated-input checks for BGR", async () => {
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
  expect(() => decodeImage(input.subarray(0, -1))).toThrow("Truncated SUN");
  await expect(decodeImageToStorage(source(input.subarray(0, -1)), storage, signal)).rejects.toThrow("Truncated SUN");
});

it("continues rejecting unsupported type-1 layouts", () => {
  for (const [offset, value] of [[12, 32], [24, 1], [28, 3]] as const) {
    const bytes = Buffer.from(input); bytes.writeUInt32BE(value, offset);
    expect(() => decodeImage(bytes)).toThrow("Unsupported SUN pixel layout");
  }
});
