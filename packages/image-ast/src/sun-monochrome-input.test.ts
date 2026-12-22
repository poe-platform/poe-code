import { expect, it, vi } from "vitest";
import sharp, { decodeImage, decodeImageToStorage, readImageMetadata, readImageMetadataFromSource } from "./index.js";
import fixture from "./fixtures/sun-monochrome.json";

const input = Buffer.from(fixture.case.files["/in.sun"], "hex");
const expected = new Uint8Array(Buffer.from(fixture.expectedRGBA, "hex"));
const source = (bytes: Uint8Array) => ({ size: bytes.length, read: vi.fn(async (position: number, length: number) => bytes.subarray(position, position + length)) });

it("matches recorded monochrome pixels through sync, buffered, and retained readers", async () => {
  expect(fixture.native).toEqual([0, fixture.expectedRGBA, ""]);
  for (const width of [8, 7]) {
    const bytes = Buffer.from(input); bytes.writeUInt32BE(width, 4);
    // The unused low bit and alignment bytes must not become pixels.
    bytes[33] = 0xff; bytes[35] = 0xab;
    const pixels = new Uint8Array([...expected.subarray(0, width * 4), ...expected.subarray(32, 32 + width * 4)]);
    expect(decodeImage(bytes).data).toEqual(pixels);
    expect(new Uint8Array(await sharp(bytes).ensureAlpha().raw().toBuffer())).toEqual(pixels);
    const data = new Uint8Array(pixels.length);
    const storage = { allocate: vi.fn(() => 0), read: vi.fn(async () => data), write: vi.fn(async (position: number, chunk: Uint8Array) => { data.set(chunk, position); }) };
    await decodeImageToStorage(source(bytes), storage, new AbortController().signal);
    expect(data).toEqual(pixels);
    expect(storage.allocate).toHaveBeenCalledWith(pixels.length);
    const metadata = readImageMetadata(bytes);
    expect(metadata).toMatchObject({ format: "sun", width, height: 2, channels: 1, space: "b-w", bitsPerSample: 1, hasAlpha: false });
    expect(await readImageMetadataFromSource(source(bytes), new AbortController().signal)).toEqual(metadata);
  }
});

it("bounds wide packed rows and preserves MSB-first pixels across chunk boundaries", async () => {
  const width = 2051, stride = 258, bytes = Buffer.alloc(32 + stride * 2, 0xff);
  input.copy(bytes, 0, 0, 32); bytes.writeUInt32BE(width, 4); bytes.writeUInt32BE(stride * 2, 16);
  const expected = new Uint8Array(width * 2 * 4);
  for (let y = 0; y < 2; y++) for (let x = 0; x < width; x++) {
    const white = (x + y) % 3 === 0;
    if (white) bytes[32 + y * stride + (x >> 3)]! &= ~(0x80 >> (x % 8));
    expected.set(white ? [255, 255, 255, 255] : [0, 0, 0, 255], (y * width + x) * 4);
  }
  expect(decodeImage(bytes).data).toEqual(expected);
  const retained = source(bytes), data = new Uint8Array(expected.length), scratch = new Uint8Array(128), controller = new AbortController();
  retained.read.mockImplementation(async (position, length) => {
    scratch.set(bytes.subarray(position, position + length)); return scratch.subarray(0, length);
  });
  const storage = { allocate: vi.fn(() => 0), read: vi.fn(async () => data), write: vi.fn(async (position: number, chunk: Uint8Array) => { data.set(chunk, position); }) };
  await decodeImageToStorage(retained, storage, controller.signal);
  expect(data).toEqual(expected);
  expect(Math.max(...retained.read.mock.calls.map(([, length]) => length))).toBeLessThanOrEqual(128);
  expect(Math.max(...storage.write.mock.calls.map(([, chunk]) => chunk.length))).toBeLessThanOrEqual(4096);
  retained.read.mockImplementation(async (position, length) => bytes.subarray(position, position + length - Number(position > 0)));
  await expect(decodeImageToStorage(retained, storage, controller.signal)).rejects.toThrow("Truncated SUN source");
  retained.read.mockImplementation(async (position, length) => bytes.subarray(position, position + length));
  storage.write.mockClear();
  storage.write.mockImplementation(async () => { controller.abort(new Error("cancelled")); });
  await expect(decodeImageToStorage(retained, storage, controller.signal)).rejects.toThrow("cancelled");
  expect(storage.write).toHaveBeenCalledTimes(1);
});

it("checks pixel and storage ceilings before allocating or reading packed pixels", async () => {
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
  expect(() => decodeImage(input, { signal: controller.signal })).toThrow("cancelled");
  await expect(decodeImageToStorage(retained, storage, controller.signal)).rejects.toThrow("cancelled");
  expect(retained.read).not.toHaveBeenCalled();
});

it("rejects truncated packed rows and unsupported maps and raster types", async () => {
  const invalid = [input.subarray(0, -1)];
  for (const [offset, value] of [[4, 0], [8, 0], [12, 2], [20, 2], [20, 3], [24, 1], [28, 3]] as const) {
    const bytes = Buffer.from(input); bytes.writeUInt32BE(value, offset); invalid.push(bytes);
  }
  for (const bytes of invalid) {
    const storage = { allocate: vi.fn(() => 0), read: vi.fn(async () => new Uint8Array()), write: vi.fn(async () => {}) };
    expect(() => decodeImage(bytes)).toThrow();
    await expect(decodeImageToStorage(source(bytes), storage, new AbortController().signal)).rejects.toThrow();
    expect(storage.allocate).not.toHaveBeenCalled();
  }
});
