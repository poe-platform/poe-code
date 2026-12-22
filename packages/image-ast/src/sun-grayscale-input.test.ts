import { expect, it, vi } from "vitest";
import sharp, { decodeImage, decodeImageToStorage, readImageMetadata, readImageMetadataFromSource } from "./index.js";
import fixture from "./fixtures/sun-grayscale.json";

const input = Buffer.from(fixture.input, "hex");
const expected = new Uint8Array(Buffer.from(fixture.expectedRGBA, "hex"));
const source = (bytes: Uint8Array) => ({ size: bytes.length, read: vi.fn(async (position: number, length: number) => bytes.subarray(position, position + length)) });

it("matches recorded native grayscale pixels through synchronous, buffered, and retained decoding", async () => {
  expect(fixture.native).toEqual([0, fixture.expectedRGBA, ""]);
  expect(decodeImage(input).data).toEqual(expected);
  expect(new Uint8Array(await sharp(input).ensureAlpha().raw().toBuffer())).toEqual(expected);
  const data = new Uint8Array(expected.length);
  const storage = { allocate: vi.fn(() => 0), read: vi.fn(async () => data), write: vi.fn(async (position: number, chunk: Uint8Array) => { data.set(chunk, position); }) };
  await decodeImageToStorage(source(input), storage, new AbortController().signal);
  expect(data).toEqual(expected);
  expect(storage.allocate).toHaveBeenCalledWith(expected.length);
});

it("reports grayscale metadata consistently", async () => {
  const metadata = readImageMetadata(input);
  expect(metadata).toMatchObject({ format: "sun", width: 8, height: 2, channels: 1, space: "b-w", hasAlpha: false, bitsPerSample: 8 });
  expect(await readImageMetadataFromSource(source(input), new AbortController().signal)).toEqual(metadata);
});

it("skips nonzero padding and bounds wide grayscale rows", async () => {
  const width = 2051, stride = width + 1, bytes = Buffer.alloc(32 + stride * 2, 0xab);
  input.copy(bytes, 0, 0, 32); bytes.writeUInt32BE(width, 4); bytes.writeUInt32BE(stride * 2, 16);
  const expected = new Uint8Array(width * 2 * 4);
  for (let y = 0; y < 2; y++) for (let x = 0; x < width; x++) {
    const gray = (x + y) % 256;
    bytes[32 + y * stride + x] = gray;
    expected.set([gray, gray, gray, 255], (y * width + x) * 4);
  }
  expect(decodeImage(bytes).data).toEqual(expected);
  const retained = source(bytes), data = new Uint8Array(expected.length), controller = new AbortController();
  const storage = { allocate: vi.fn(() => 0), read: vi.fn(async () => data), write: vi.fn(async (position: number, chunk: Uint8Array) => { data.set(chunk, position); }) };
  await decodeImageToStorage(retained, storage, controller.signal);
  expect(data).toEqual(expected);
  expect(Math.max(...retained.read.mock.calls.map(([, length]) => length))).toBeLessThanOrEqual(1024);
  expect(Math.max(...storage.write.mock.calls.map(([, chunk]) => chunk.length))).toBeLessThanOrEqual(4096);
  retained.read.mockImplementation(async (position, length) => bytes.subarray(position, position + length - Number(position > 0)));
  await expect(decodeImageToStorage(retained, storage, controller.signal)).rejects.toThrow("Truncated SUN source");
  retained.read.mockImplementation(async (position, length) => bytes.subarray(position, position + length));
  storage.write.mockClear();
  storage.write.mockImplementation(async () => { controller.abort(new Error("cancelled")); });
  await expect(decodeImageToStorage(retained, storage, controller.signal)).rejects.toThrow("cancelled");
  expect(storage.write).toHaveBeenCalledTimes(1);
});

it("checks pixel and decoded-byte ceilings before allocating or reading pixels", async () => {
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
  retained.read.mockClear();
  await expect(decodeImageToStorage(retained, storage, controller.signal)).rejects.toThrow("cancelled");
  expect(retained.read).not.toHaveBeenCalled();
});

it("rejects truncated grayscale rasters and unsupported mapped or encoded layouts", async () => {
  const invalid = [input.subarray(0, -1)];
  for (const [offset, value] of [[12, 16], [20, 4], [20, 3], [24, 1], [28, 3]] as const) {
    const bytes = Buffer.from(input); bytes.writeUInt32BE(value, offset); invalid.push(bytes);
  }
  for (const bytes of invalid) {
    const storage = { allocate: vi.fn(() => 0), read: vi.fn(async () => new Uint8Array()), write: vi.fn(async () => {}) };
    expect(() => decodeImage(bytes)).toThrow();
    await expect(decodeImageToStorage(source(bytes), storage, new AbortController().signal)).rejects.toThrow();
    expect(storage.allocate).not.toHaveBeenCalled();
  }
});
