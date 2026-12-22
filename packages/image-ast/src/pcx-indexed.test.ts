import { expect, it, vi } from "vitest";
import { decodePcxImage, decodePcxToStorage, readPcxHeader } from "./codecs/pcx-input.js";
import fixture from "./fixtures/pcx-indexed.json" with { type: "json" };

const input = () => new Uint8Array(Buffer.from(fixture.pcx, "hex"));
const expected = Uint8Array.from(Array.from(Buffer.from(fixture.rgb, "hex")).flatMap((value, index) => index % 3 === 2 ? [value, 255] : [value]));

for (const retained of [false, true]) {
  async function decode(bytes: Uint8Array) {
    if (!retained) return decodePcxImage(bytes);
    const output = new Uint8Array(expected.length);
    const image = await decodePcxToStorage({ size: bytes.length, read: async (position, length) => bytes.subarray(position, position + length) }, {
      allocate: () => 0,
      write: async (position, data) => { output.set(data, position); },
      read: async (position, length) => output.subarray(position, position + length)
    }, new AbortController().signal);
    return { ...image, data: output };
  }

  it(`decodes the recorded 25-color PCX palette (${retained ? "retained" : "buffered"})`, async () => {
    expect(await decode(input())).toMatchObject({ width: 65, height: 2, channels: 3, hasAlpha: false, data: expected });
  });

  it(`rejects missing palettes and raster runs entering the palette (${retained ? "retained" : "buffered"})`, async () => {
    const bytes = input(), paletteOffset = bytes.length - 769;
    const missingMarker = bytes.slice(); missingMarker[paletteOffset] = 0;
    await expect(decode(missingMarker)).rejects.toThrow("PCX palette");
    await expect(decode(bytes.subarray(0, paletteOffset))).rejects.toThrow("PCX palette");
    const truncated = new Uint8Array(129 + 769);
    truncated.set(bytes.subarray(0, 128)); truncated[128] = 193;
    truncated.set(bytes.subarray(paletteOffset), 129);
    await expect(decode(truncated)).rejects.toThrow("Truncated PCX pixels");
    const overflowing = bytes.slice(); overflowing[128] = 255; overflowing[130] = 255;
    await expect(decode(overflowing)).rejects.toThrow("PCX run length");
  });

  it.each([0, 1])(`decodes byte indices with encoding %s and ignores row padding (${retained ? "retained" : "buffered"})`, async encoding => {
    const bytes = input(), padded = new Uint8Array(128 + 66 * 2 + 769);
    padded.set(bytes.subarray(0, 128)); padded[2] = 0; padded[66] = 66;
    padded.set(bytes.subarray(-769), 128 + 132);
    // Indices 0 and 255 verify the entire byte-index range, including escaped RLE values.
    const palette = padded.subarray(-768);
    for (let y = 0; y < 2; y++) for (let x = 0; x < 66; x++) padded[128 + y * 66 + x] = x === 65 ? 123 : (x + y) % 2 ? 255 : 0;
    const raster = padded.subarray(128, -769);
    const encoded = encoding ? Uint8Array.from(Array.from(raster).flatMap(value => value >= 192 ? [193, value] : [value])) : raster;
    const payload = new Uint8Array(128 + encoded.length + 769);
    payload.set(padded.subarray(0, 128)); payload[2] = encoding;
    payload.set(encoded, 128); payload.set(padded.subarray(-769), 128 + encoded.length);
    const image = await decode(payload);
    for (let y = 0; y < 2; y++) for (let x = 0; x < 65; x++) {
      const index = (x + y) % 2 ? 255 : 0;
      expect(image.data.subarray((y * 65 + x) * 4, (y * 65 + x) * 4 + 4)).toEqual(Uint8Array.of(...palette.subarray(index * 3, index * 3 + 3), 255));
    }
  });
}

it("validates indexed stride and keeps bit-packed PCX separate", () => {
  const bytes = input(); bytes[66] = 64;
  expect(() => readPcxHeader(bytes)).toThrow("scanline size");
  bytes[66] = 65; bytes[3] = 4;
  expect(() => readPcxHeader(bytes)).toThrow("Unsupported PCX pixel layout");
});

it("checks indexed pixel limits before allocation and cancels palette reads", async () => {
  const bytes = input(), controller = new AbortController();
  const storage = { allocate: vi.fn(() => 0), write: vi.fn(async () => {}), read: async () => new Uint8Array() };
  const source = { size: bytes.length, read: vi.fn(async (position: number, length: number) => bytes.subarray(position, position + length)) };
  expect(() => decodePcxImage(bytes, { limitInputPixels: 129 })).toThrow("pixel limit");
  await expect(decodePcxToStorage(source, storage, controller.signal, { limitInputPixels: 129 })).rejects.toThrow("pixel limit");
  expect(storage.allocate).not.toHaveBeenCalled();
  source.read.mockImplementation(async (position, length) => {
    if (length > 128) controller.abort(new Error("cancel palette"));
    return bytes.subarray(position, position + length);
  });
  await expect(decodePcxToStorage(source, storage, controller.signal)).rejects.toThrow("cancel palette");
  expect(storage.write).not.toHaveBeenCalled();
  expect(() => decodePcxImage(bytes, { signal: controller.signal })).toThrow("cancel palette");
});


it("decodes wide indexed rows with borrowed source pages and bounded output chunks", async () => {
  const width = 3001, stride = 3002, bytes = new Uint8Array(128 + stride * 2 + 769);
  bytes.set(input().subarray(0, 128)); bytes[2] = 0;
  const header = new DataView(bytes.buffer);
  header.setUint16(8, width - 1, true); header.setUint16(66, stride, true);
  bytes.fill(255, 128, 128 + stride);
  bytes[bytes.length - 769] = 12;
  bytes.set([17, 19, 23], bytes.length - 768);
  bytes.set([7, 11, 13], bytes.length - 3);
  const scratch = new Uint8Array(4096), output = new Uint8Array(width * 2 * 4);
  const source = { size: bytes.length, read: vi.fn(async (position: number, length: number) => {
    scratch.fill(0); scratch.set(bytes.subarray(position, position + length));
    return scratch.subarray(0, length);
  }) };
  const storage = {
    allocate: vi.fn(() => 0),
    write: vi.fn(async (position: number, chunk: Uint8Array) => { output.set(chunk, position); }),
    read: async (position: number, length: number) => output.subarray(position, position + length)
  };
  await decodePcxToStorage(source, storage, new AbortController().signal);
  expect(output).toEqual(Uint8Array.from([
    ...Array.from({ length: width }, () => [7, 11, 13, 255]).flat(),
    ...Array.from({ length: width }, () => [17, 19, 23, 255]).flat()
  ]));
  expect(storage.allocate).toHaveBeenCalledExactlyOnceWith(width * 2 * 4);
  expect(Math.max(...source.read.mock.calls.map(([, length]) => length))).toBeLessThanOrEqual(4096);
  expect(Math.max(...storage.write.mock.calls.map(([, chunk]) => chunk.length))).toBeLessThanOrEqual(4096);
});
