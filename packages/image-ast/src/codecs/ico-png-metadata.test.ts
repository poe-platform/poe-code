import { expect, it, vi } from "vitest";
import { readIcoEntry, decodeIcoImage } from "./ico-input.js";
import { readIcoEntryFromSource } from "./ico-input-storage.js";
import { readPngMetadata } from "./png.js";

// 3x2, 16-bit grayscale; distinct low bytes keep the native depth at 16.
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAMAAAACEAAAAADoj+WFAAAAFklEQVR4nGMQlFE3svVgEJLVMLbzBAANPAIdfFxCRQAAAABJRU5ErkJggg==", "base64");
function icon(payload: Uint8Array, kind = 1) {
  const directory = Buffer.alloc(22);
  directory.writeUInt16LE(kind, 2); directory.writeUInt16LE(1, 4);
  directory[6] = 3; directory[7] = 2;
  directory.writeUInt16LE(1, 10); directory.writeUInt16LE(kind === 1 ? 32 : 2, 12);
  directory.writeUInt32LE(payload.length, 14); directory.writeUInt32LE(22, 18);
  return Buffer.concat([directory, payload]);
}
const signal = new AbortController().signal;

it.each([1, 2])("preserves PNG metadata, container identity and input size (kind %i)", async kind => {
  const bytes = icon(png, kind), containerFormat = kind === 1 ? "ico" : "cur";
  const source = { size: bytes.length, read: vi.fn(async (position: number, length: number) => bytes.subarray(position, position + length)) };
  const expected = { ...readPngMetadata(png), containerFormat, pages: 1, size: bytes.length };
  expect(readIcoEntry(bytes).metadata).toEqual(expected);
  expect((await readIcoEntryFromSource(source, signal)).metadata).toEqual(expected);
  expect(decodeIcoImage(bytes)).toMatchObject(expected);
});

it("skips compressed pixels with bounded metadata reads", async () => {
  const idat = Buffer.alloc(1024 * 1024 + 12);
  idat.writeUInt32BE(idat.length - 12); idat.write("IDAT", 4);
  // Deliberately invalid compressed pixels: metadata must neither read nor decode them.
  const bytes = icon(Buffer.concat([png.subarray(0, 33), idat, png.subarray(-12)]));
  const read = vi.fn(async (position: number, length: number) => {
    expect(length).toBeLessThanOrEqual(40);
    expect(position + length <= 22 + 41 || position >= 22 + 33 + idat.length).toBe(true);
    return bytes.subarray(position, position + length);
  });
  const result = await readIcoEntryFromSource({ size: bytes.length, read }, signal);
  expect(result.metadata).toMatchObject({ format: "png", depth: "ushort", channels: 1, hasAlpha: false, size: bytes.length });
  expect(read.mock.calls.reduce((total, [, length]) => total + length, 0)).toBeLessThan(150);
});

it.each(["dimensions", "range", "payload", "page", "pixels"])("validates ICO PNG %s on both metadata paths", async fault => {
  const bytes = icon(png);
  if (fault === "dimensions") bytes[6] = 4;
  if (fault === "range") bytes.writeUInt32LE(bytes.length, 18);
  if (fault === "payload") bytes.writeUInt32LE(png.length - 1, 14);
  const options = fault === "page" ? { page: 1 } : fault === "pixels" ? { limitInputPixels: 5 } : undefined;
  const source = { size: bytes.length, async read(position: number, length: number) { return bytes.subarray(position, position + length); } };
  expect(() => readIcoEntry(bytes, options)).toThrow();
  await expect(readIcoEntryFromSource(source, signal, options)).rejects.toThrow();
});
