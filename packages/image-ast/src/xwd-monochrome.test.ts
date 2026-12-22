import { expect, it, vi } from "vitest";
import { decodeXwdImage, decodeXwdToStorage, readXwdHeader } from "./codecs/xwd-input.js";
import { decodeImage, decodeImageToStorage } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: input.xwd -depth 16 -endian MSB rgba:out.raw.
// With no palette and zero channel masks, native returns opaque black for both bits.
const input = () => new Uint8Array(Buffer.from("0000006900000007000000020000000100000003000000020000000000000001000000200000000100000020000000010000000400000000000000000000000000000000000000080000010000000000000000030000000200000000000000000000000074696e790040000000a0000000", "hex"));
const nativeRgba16 = "000000000000ffff000000000000ffff000000000000ffff000000000000ffff000000000000ffff000000000000ffff";

it("accepts the recorded StaticGray ZPixmap in buffered and retained decoding", async () => {
  const bytes = input(), reference = Buffer.from(nativeRgba16, "hex");
  const expected = Uint8Array.from({ length: reference.length / 2 }, (_, i) => reference.readUInt16BE(i * 2) / 257);
  expect(decodeImage(bytes).data).toEqual(expected);
  expect(readXwdHeader(bytes).metadata).toMatchObject({ width: 3, height: 2, channels: 3, hasAlpha: false });
  const output = new Uint8Array(expected.length);
  const source = { size: bytes.length, read: vi.fn(async (position: number, length: number) => bytes.subarray(position, position + length)) };
  const storage = { allocate: vi.fn(() => 0), write: vi.fn(async (position: number, data: Uint8Array) => { output.set(data, position); }), read: vi.fn(async () => output) };
  await decodeImageToStorage(source, storage, new AbortController().signal);
  expect(output).toEqual(expected);
  expect(storage.allocate).toHaveBeenCalledWith(expected.length);
});

it.each([
  [0, 0, 8], [1, 1, 8], [0, 1, 16], [1, 0, 16], [0, 1, 32], [1, 0, 32], [0, 0, 32], [1, 1, 32]
])("decodes bit order %s, byte order %s, bitmap unit %s across blocks and padded rows", async (bitOrder, byteOrder, unit) => {
  const width = 1033, stride = 132, bytes = new Uint8Array(105 + stride * 2);
  bytes.set(input().subarray(0, 105));
  const header = new DataView(bytes.buffer);
  for (const [offset, value] of [[16, width], [28, byteOrder], [32, unit], [36, bitOrder], [48, stride], [56, 1], [60, 1], [64, 1]]) header.setUint32(offset!, value!);
  const expected = new Uint8Array(width * 2 * 4);
  // Distinct bytes within each unit and nonzero padding detect order/stride mistakes.
  for (let y = 0; y < 2; y++) for (let x = 0; x < stride * 8; x++) {
    const bit = Number((x * 7 + y * 3) % 11 < 5);
    const byte = Math.floor(x / 8), unitBytes = unit / 8;
    const offset = byteOrder === bitOrder ? byte : Math.floor(byte / unitBytes) * unitBytes + unitBytes - 1 - byte % unitBytes;
    bytes[105 + y * stride + offset]! |= bit << (bitOrder ? 7 - x % 8 : x % 8);
    if (x < width) expected.set([bit * 255, bit * 255, bit * 255, 255], (y * width + x) * 4);
  }
  expect(decodeXwdImage(bytes).data).toEqual(expected);
  const output = new Uint8Array(expected.length);
  const source = { size: bytes.length, read: vi.fn(async (position: number, length: number) => bytes.subarray(position, position + length)) };
  const storage = { allocate: vi.fn(() => 0), write: vi.fn(async (position: number, data: Uint8Array) => { output.set(data, position); }), read: vi.fn(async () => output) };
  await decodeXwdToStorage(source, storage, new AbortController().signal);
  expect(output).toEqual(expected);
  expect(Math.max(...source.read.mock.calls.map(([, length]) => length))).toBeLessThanOrEqual(128);
  expect(Math.max(...storage.write.mock.calls.map(([, data]) => data.length))).toBeLessThanOrEqual(4096);
});

it.each([[8, 1], [12, 2], [28, 2], [32, 0], [32, 24], [36, 2], [40, 0], [40, 24], [44, 8], [48, 0], [48, 3], [56, 2], [76, 1]])(
  "rejects unsupported monochrome header field %s=%s before allocation", async (offset, value) => {
    const bytes = input();
    new DataView(bytes.buffer).setUint32(offset, value);
    expect(() => decodeXwdImage(bytes)).toThrow("XWD");
    const storage = { allocate: vi.fn(() => 0), write: vi.fn(async () => {}), read: vi.fn(async () => new Uint8Array()) };
    await expect(decodeXwdToStorage({ size: bytes.length, read: async () => bytes.subarray(0, 100) }, storage, new AbortController().signal)).rejects.toThrow("XWD");
    expect(storage.allocate).not.toHaveBeenCalled();
  }
);

it("enforces monochrome pixel limits, truncation, cancellation and short reads", async () => {
  const bytes = input(), signal = new AbortController().signal;
  const storage = { allocate: vi.fn(() => 0), write: vi.fn(async () => {}), read: vi.fn(async () => new Uint8Array()) };
  const source = { size: bytes.length, read: vi.fn(async (position: number, length: number) => bytes.subarray(position, position + length)) };
  expect(() => decodeXwdImage(bytes, { limitInputPixels: 5 })).toThrow("pixel limit");
  await expect(decodeXwdToStorage(source, storage, signal, { limitInputPixels: 5 })).rejects.toThrow("pixel limit");
  expect(storage.allocate).not.toHaveBeenCalled();
  expect(() => decodeXwdImage(bytes.subarray(0, -1))).toThrow("Truncated XWD");
  const controller = new AbortController(); controller.abort(new Error("cancelled"));
  await expect(decodeXwdToStorage(source, storage, controller.signal)).rejects.toThrow("cancelled");
  source.read.mockImplementation(async (position, length) => bytes.subarray(position, position + length - Number(position > 0)));
  await expect(decodeXwdToStorage(source, storage, signal)).rejects.toThrow("Truncated XWD source");
});
