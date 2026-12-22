import { expect, it, vi } from "vitest";
import sharp, { decodeImage, decodeImageToStorage, readImageMetadata, readImageMetadataFromSource } from "./index.js";
import fixture from "./fixtures/sun-rle.json" with { type: "json" };

// ImageMagick 7.1.2-35 Q16-HDRI: magick /in.sun -depth 8 rgba:/out.raw.
// Neutral samples avoid the conflicting chromatic type-2 reference behavior.
const input = Buffer.from(fixture.input, "hex");
const expected = Buffer.from(fixture.native[1] as string, "hex");
const source = (bytes: Uint8Array) => ({ size: bytes.length, read: vi.fn(async (position: number, length: number) => bytes.subarray(position, position + length)) });

it("decodes the recorded neutral RLE raster and metadata through buffered and retained readers", async () => {
  expect(Buffer.from(decodeImage(input).data)).toEqual(expected);
  expect(Buffer.from(await sharp(input).ensureAlpha().raw().toBuffer())).toEqual(expected);
  const retained = source(input), signal = new AbortController().signal, data = new Uint8Array(expected.length);
  const storage = { allocate: vi.fn(() => 0), write: vi.fn(async (position: number, chunk: Uint8Array) => { data.set(chunk, position); }), read: vi.fn(async () => data) };
  const image = await decodeImageToStorage(retained, storage, signal);
  expect(Buffer.from(data)).toEqual(expected);
  expect(image).toMatchObject({ width: 8, height: 2, channels: 3, hasAlpha: false });
  const metadata = readImageMetadata(input);
  expect(metadata).toMatchObject({ format: "sun", width: 8, height: 2, channels: 3, hasAlpha: false, size: input.length });
  expect(await readImageMetadataFromSource(retained, signal)).toEqual(metadata);
});

function raster(width: number, height: number, encoded: number[]) {
  const bytes = Buffer.concat([input.subarray(0, 32), Buffer.from(encoded)]);
  bytes.writeUInt32BE(width, 4); bytes.writeUInt32BE(height, 8); bytes.writeUInt32BE(encoded.length, 16);
  return bytes;
}

it("expands escaped markers and runs across odd-row padding", () => {
  const bytes = raster(1, 2, [0x80, 0, 0x80, 0, 0x80, 0, 0x80, 4, 0x48]);
  expect(Buffer.from(decodeImage(bytes).data).toString("hex")).toBe("808080ff484848ff");
});

it("rejects truncated, overlong, and unterminated runs through both readers", async () => {
  const signal = new AbortController().signal;
  const storage = { allocate: vi.fn(() => 0), write: vi.fn(async () => {}), read: vi.fn(async () => new Uint8Array()) };
  const cases = [raster(1, 1, []), raster(1, 1, [0x80]), raster(1, 1, [0x80, 3]), raster(1, 1, [0x80, 2, 1]), raster(1, 1, [0x80, 4, 1]), input.subarray(0, -1)];
  // A short declared payload cannot consume trailing bytes from outside that payload.
  const declared = Buffer.from(input); declared.writeUInt32BE(8, 16); cases.push(declared);
  for (const bytes of cases) {
    expect(() => decodeImage(bytes)).toThrow("SUN");
    await expect(decodeImageToStorage(source(bytes), storage, signal)).rejects.toThrow("SUN");
  }
});

it("checks pixel and storage ceilings before allocating or reading compressed pixels", async () => {
  const retained = source(input), signal = new AbortController().signal;
  const storage = { allocate: vi.fn(() => { throw new Error("storage quota"); }), write: vi.fn(async () => {}), read: vi.fn(async () => new Uint8Array()) };
  expect(() => decodeImage(input, { limitInputPixels: 15 })).toThrow("pixel limit");
  await expect(decodeImageToStorage(retained, storage, signal, { limitInputPixels: 15 })).rejects.toThrow("pixel limit");
  await expect(readImageMetadataFromSource(retained, signal, { limitInputPixels: 15 })).rejects.toThrow("pixel limit");
  expect(storage.allocate).not.toHaveBeenCalled();
  retained.read.mockClear();
  await expect(decodeImageToStorage(retained, storage, signal)).rejects.toThrow("storage quota");
  expect(storage.allocate).toHaveBeenCalledWith(64);
  expect(retained.read.mock.calls.every(([position, length]) => position === 0 && length <= 138)).toBe(true);
  expect(storage.write).not.toHaveBeenCalled();
});

it("bounds compressed reads and decoded chunks, including a run split across read boundaries", async () => {
  const width = 2051, stride = width * 3 + 1;
  const encoded = [...new Array<number>(4095).fill(0x48), 0x80, 4, 0x80, ...new Array<number>(stride * 2 - 4100).fill(0x48)];
  const bytes = raster(width, 2, encoded), retained = source(bytes), scratch = new Uint8Array(4096);
  retained.read.mockImplementation(async (position, length) => {
    scratch.set(bytes.subarray(position, position + length)); return scratch.subarray(0, length);
  });
  const controller = new AbortController(), data = new Uint8Array(width * 2 * 4);
  const storage = { allocate: vi.fn(() => 0), write: vi.fn(async (position: number, chunk: Uint8Array) => { data.set(chunk, position); }), read: vi.fn(async () => data) };
  await decodeImageToStorage(retained, storage, controller.signal);
  expect(data).toEqual(decodeImage(bytes).data);
  expect(Math.max(...retained.read.mock.calls.map(([, length]) => length))).toBeLessThanOrEqual(4096);
  expect(Math.max(...storage.write.mock.calls.map(([, chunk]) => chunk.length))).toBeLessThanOrEqual(4096);
  storage.write.mockClear();
  storage.write.mockImplementation(async () => { controller.abort(new Error("cancelled")); });
  await expect(decodeImageToStorage(retained, storage, controller.signal)).rejects.toThrow("cancelled");
  expect(storage.write).toHaveBeenCalledTimes(1);
  expect(() => decodeImage(bytes, { signal: controller.signal })).toThrow("cancelled");
  retained.read.mockImplementation(async (position, length) => bytes.subarray(position, position + length - Number(position > 0)));
  await expect(decodeImageToStorage(retained, storage, new AbortController().signal)).rejects.toThrow("Truncated SUN");
});
