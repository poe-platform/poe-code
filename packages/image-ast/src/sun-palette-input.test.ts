import { expect, it, vi } from "vitest";
import { decodeImage, decodeImageToStorage, readImageMetadata, readImageMetadataFromSource } from "./index.js";
import fixture from "./fixtures/sun-palette.json";

const input = Buffer.from(fixture.case.files["/in.sun"], "hex");
const expected = new Uint8Array(Buffer.from(fixture.expectedRGBA, "hex"));
const source = (bytes: Uint8Array) => ({ size: bytes.length, read: vi.fn(async (position: number, length: number) => bytes.subarray(position, position + length)) });

it("reads the recorded indexed Sun raster and preserves palette metadata", async () => {
  expect(fixture.native).toEqual([0, fixture.expectedRGBA, ""]);
  expect(decodeImage(input)).toMatchObject({ data: expected, isPalette: true });
  const data = new Uint8Array(expected.length), signal = new AbortController().signal;
  const storage = { allocate: vi.fn(() => 0), read: vi.fn(async () => data), write: vi.fn(async (position: number, bytes: Uint8Array) => { data.set(bytes, position); }) };
  expect(await decodeImageToStorage(source(input), storage, signal)).toMatchObject({ isPalette: true });
  expect(data).toEqual(expected);
  const metadata = readImageMetadata(input);
  expect(metadata).toMatchObject({ format: "sun", width: 8, height: 2, channels: 3, hasAlpha: false, isPalette: true, bitsPerSample: 8 });
  expect(await readImageMetadataFromSource(source(input), signal)).toEqual(metadata);
});

it("bounds indexed row chunks, skips padding, and retains the palette when source buffers are reused", async () => {
  const width = 2051, stride = width + 1, bytes = Buffer.alloc(44 + stride * 2, 0xff);
  input.copy(bytes, 0, 0, 44); bytes.writeUInt32BE(width, 4); bytes.writeUInt32BE(stride * 2, 16);
  const colors = [[240, 17, 30, 255], [3, 128, 127, 255], [60, 45, 211, 255], [45, 188, 128, 255]];
  const expected = new Uint8Array(width * 2 * 4);
  for (let y = 0; y < 2; y++) for (let x = 0; x < width; x++) {
    const index = (x + y) % 4;
    bytes[44 + y * stride + x] = index;
    expected.set(colors[index]!, (y * width + x) * 4);
  }
  expect(decodeImage(bytes).data).toEqual(expected);
  const retained = source(bytes), scratch = new Uint8Array(4096), data = new Uint8Array(expected.length);
  retained.read.mockImplementation(async (position, length) => {
    scratch.fill(0); scratch.set(bytes.subarray(position, position + length));
    return scratch.subarray(0, length);
  });
  const controller = new AbortController();
  const storage = { allocate: vi.fn(() => 0), read: vi.fn(async () => data), write: vi.fn(async (position: number, chunk: Uint8Array) => { data.set(chunk, position); }) };
  await decodeImageToStorage(retained, storage, controller.signal);
  expect(data).toEqual(expected);
  expect(Math.max(...retained.read.mock.calls.map(([, length]) => length))).toBeLessThanOrEqual(1024);
  expect(Math.max(...storage.write.mock.calls.map(([, chunk]) => chunk.length))).toBeLessThanOrEqual(4096);
  storage.write.mockClear();
  storage.write.mockImplementation(async () => { controller.abort(new Error("cancelled")); });
  await expect(decodeImageToStorage(retained, storage, controller.signal)).rejects.toThrow("cancelled");
  expect(storage.write).toHaveBeenCalledTimes(1);
});

it("enforces pixel ceilings and storage quotas before decoding the palette", async () => {
  const retained = source(input), signal = new AbortController().signal;
  const storage = { allocate: vi.fn(() => { throw new Error("storage quota"); }), read: vi.fn(async () => new Uint8Array()), write: vi.fn(async () => {}) };
  expect(() => decodeImage(input, { limitInputPixels: 15 })).toThrow("pixel limit");
  await expect(decodeImageToStorage(retained, storage, signal, { limitInputPixels: 15 })).rejects.toThrow("pixel limit");
  await expect(readImageMetadataFromSource(retained, signal, { limitInputPixels: 15 })).rejects.toThrow("pixel limit");
  expect(storage.allocate).not.toHaveBeenCalled();
  retained.read.mockClear();
  await expect(decodeImageToStorage(retained, storage, signal)).rejects.toThrow("storage quota");
  expect(storage.allocate).toHaveBeenCalledWith(64);
  expect(retained.read.mock.calls.every(([position]) => position === 0)).toBe(true);
  expect(storage.write).not.toHaveBeenCalled();
});

it("honors cancellation before input and while reading the palette", async () => {
  const storage = { allocate: vi.fn(() => 0), read: vi.fn(async () => new Uint8Array()), write: vi.fn(async () => {}) };
  for (const abortBefore of [true, false]) {
    const controller = new AbortController(), reason = new Error("cancelled"), retained = source(input);
    if (abortBefore) controller.abort(reason);
    else retained.read.mockImplementation(async (position, length) => {
      if (position === 32) controller.abort(reason);
      return input.subarray(position, position + length);
    });
    await expect(decodeImageToStorage(retained, storage, controller.signal)).rejects.toBe(reason);
    if (abortBefore) expect(retained.read).not.toHaveBeenCalled();
    expect(storage.write).not.toHaveBeenCalled();
  }
});

it("rejects malformed palettes, missing entries, truncated rasters, and short retained reads", async () => {
  const signal = new AbortController().signal;
  const storage = { allocate: vi.fn(() => 0), read: vi.fn(async () => new Uint8Array()), write: vi.fn(async () => {}) };
  const malformed = [input.subarray(0, 43), input.subarray(0, -1)];
  for (const [offset, value] of [[24, 0], [24, 2], [28, 0], [28, 11], [28, 771]] as const) {
    const bytes = Buffer.from(input); bytes.writeUInt32BE(value, offset); malformed.push(bytes);
  }
  const missing = Buffer.from(input); missing[44] = 4; malformed.push(missing);
  for (const bytes of malformed) {
    expect(() => decodeImage(bytes)).toThrow();
    await expect(decodeImageToStorage(source(bytes), storage, signal)).rejects.toThrow();
  }
  for (const shortAt of [32, 44]) {
    const retained = source(input);
    retained.read.mockImplementation(async (position, length) => input.subarray(position, position + length - Number(position === shortAt)));
    await expect(decodeImageToStorage(retained, storage, signal)).rejects.toThrow("Truncated SUN source");
  }
});
