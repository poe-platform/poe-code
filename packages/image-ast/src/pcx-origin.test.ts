import { expect, it, vi } from "vitest";
import { decodeImage, decodeImageToStorage, readImageMetadata, readImageMetadataFromSource } from "./index.js";
import origin from "./fixtures/pcx-origin.json" with { type: "json" };
import fixtures from "../../../tests/fixtures/media/pcx-fixtures.json" with { type: "json" };

const source = (bytes: Uint8Array) => ({ size: bytes.length, read: vi.fn(async (position: number, length: number) => bytes.subarray(position, position + length)) });

for (const retained of [false, true]) {
  it.each([7, 0])(`preserves PCX origin %s,9 without enlarging the raster (retained=${retained})`, async x => {
    const bytes = Buffer.from(origin.pcx, "hex");
    // PCX stores unsigned inclusive bounds; native encoding clamps a negative X origin to zero.
    bytes.writeUInt16LE(x, 4); bytes.writeUInt16LE(x + 6, 8);
    const expected = { width: 7, height: 2, virtualCanvas: { width: 7, height: 2, x, y: 9 } };
    const signal = new AbortController().signal;
    const metadata = retained ? await readImageMetadataFromSource(source(bytes), signal) : readImageMetadata(bytes);
    expect(metadata).toMatchObject(expected);
    const data = new Uint8Array(7 * 2 * 4);
    const storage = {
      allocate: vi.fn(() => 0),
      write: vi.fn(async (position: number, chunk: Uint8Array) => { data.set(chunk, position); }),
      read: async (position: number, length: number) => data.subarray(position, position + length)
    };
    const image = retained ? { ...await decodeImageToStorage(source(bytes), storage, signal, { limitInputPixels: 14 }), data }
      : decodeImage(bytes, { limitInputPixels: 14 });
    expect(image).toMatchObject(expected);
    expect(Buffer.from(image.data.filter((_, i) => i % 4 !== 3)).toString("hex")).toBe(origin.rgb);
    if (retained) expect(storage.allocate).toHaveBeenCalledWith(7 * 2 * 4);
  });
}

it("keeps ordinary three-plane RGB PCX at the default origin", async () => {
  const bytes = Buffer.from(fixtures.rgb, "base64"), signal = new AbortController().signal;
  expect(readImageMetadata(bytes).virtualCanvas).toBeUndefined();
  expect((await readImageMetadataFromSource(source(bytes), signal)).virtualCanvas).toBeUndefined();
  const image = decodeImage(bytes);
  expect(image.virtualCanvas).toBeUndefined();
  expect(Buffer.from(image.data).toString("hex")).toBe("ff0000ff00ff00ff0000ffffffee00ff991177ff245384ff");
});

it("honors pixel and storage limits and cancellation with a PCX origin", async () => {
  const bytes = Buffer.from(origin.pcx, "hex"), signal = new AbortController().signal;
  const storage = { allocate: vi.fn(() => 0), write: vi.fn(async () => {}), read: vi.fn(async () => new Uint8Array()) };
  expect(() => decodeImage(bytes, { limitInputPixels: 13 })).toThrow("pixel limit");
  await expect(decodeImageToStorage(source(bytes), storage, signal, { limitInputPixels: 13 })).rejects.toThrow("pixel limit");
  expect(storage.allocate).not.toHaveBeenCalled();
  const controller = new AbortController(), reason = new Error("cancel PCX output");
  controller.abort(reason);
  await expect(decodeImageToStorage(source(bytes), storage, controller.signal)).rejects.toBe(reason);
  const duringWrite = new AbortController();
  storage.write.mockImplementationOnce(async () => { duringWrite.abort(reason); });
  await expect(decodeImageToStorage(source(bytes), storage, duringWrite.signal)).rejects.toBe(reason);
  storage.allocate.mockImplementationOnce(() => { throw new Error("storage budget"); });
  await expect(decodeImageToStorage(source(bytes), storage, signal)).rejects.toThrow("storage budget");
});
