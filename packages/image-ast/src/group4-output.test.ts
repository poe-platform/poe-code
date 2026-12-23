import { expect, it, vi } from "vitest";
import { decodeCcittFax } from "@poe-code/pdf-ast";
import { decodeImage, encodeImage } from "./codecs/index.js";
import { encodeStoredImage } from "./image-encode.js";

const input = Uint8Array.from(Buffer.from("50340a313620340a0000ffffaa555aa5", "hex"));

it("writes standalone T.6 with ImageMagick's recorded polarity", () => {
  const native = Buffer.from("26a0b9a83723a23a23a23e47447412a497492f001001", "hex");
  const encoded = encodeImage(decodeImage(input), { format: "group4" });
  const options = { Columns: 16, Rows: 4, K: -1, BlackIs1: true };
  expect(encoded).toMatchObject({ format: "group4", channels: 1 });
  expect(decodeCcittFax(encoded.data, options)).toEqual(decodeCcittFax(native, options));
  expect(decodeCcittFax(encoded.data, options)).toEqual(Uint8Array.from(input.subarray(8), byte => byte ^ 255));
});

for (const width of [1, 9, 3001, 8193]) {
  it(`encodes ${width}-pixel rows in bounded chunks without scratch storage`, async () => {
    const height = 5;
    const gray = Uint8Array.from({ length: width * height }, (_, i) => {
      const x = i % width, y = Math.floor(i / width);
      return y === 0 ? 255 : y === 1 ? 0 : y === 2 ? x % 2 * 255 : x < width / 2 ? 255 : 0;
    });
    const image = decodeImage(Buffer.concat([Buffer.from(`P5\n${width} ${height}\n255\n`), gray]));
    const { data, ...metadata } = image;
    const storage = {
      read: vi.fn(async (position: number, length: number) => data.subarray(position, position + length)),
      allocate: vi.fn(() => { throw new Error("Unexpected scratch allocation"); }),
      write: vi.fn(async () => { throw new Error("Unexpected scratch write"); })
    };
    const stream = encodeStoredImage({ ...metadata, position: 0 }, storage, new AbortController().signal, { format: "group4" });
    const chunks: Uint8Array[] = [];
    let next = await stream.next();
    while (!next.done) { chunks.push(next.value); next = await stream.next(); }
    const encoded = new Uint8Array(Buffer.concat(chunks));
    expect(encoded).toEqual(encodeImage(image, { format: "group4" }).data);
    expect(next.value).toMatchObject({ format: "group4", channels: 1, size: encoded.length });
    expect(chunks.every(chunk => chunk.length <= 4096)).toBe(true);
    expect(storage.read.mock.calls.every(([, length]) => length <= 4096)).toBe(true);
    expect(storage.allocate).not.toHaveBeenCalled();
    const packed = decodeCcittFax(encoded, { Columns: width, Rows: height, K: -1, BlackIs1: true });
    const decoded = Uint8Array.from(gray, (_, i) => packed[Math.floor(i / width) * Math.ceil(width / 8) + Math.floor(i % width / 8)]! & (128 >> (i % width % 8)) ? 255 : 0);
    expect(decoded).toEqual(gray);
  });
}

it("stops on truncated storage and cancellation during encoding", async () => {
  const { data, ...metadata } = decodeImage(input), controller = new AbortController();
  const storage = { read: vi.fn(async () => data.subarray(0, 4)), allocate: vi.fn(), write: vi.fn() };
  const image = { ...metadata, position: 0 };
  await expect(encodeStoredImage(image, storage, controller.signal, { format: "group4" }).next()).rejects.toThrow("Truncated GROUP4");
  const reason = new Error("cancel GROUP4 read");
  storage.read.mockImplementation(async () => { controller.abort(reason); return data; });
  await expect(encodeStoredImage(image, storage, controller.signal, { format: "group4" }).next()).rejects.toBe(reason);
});
