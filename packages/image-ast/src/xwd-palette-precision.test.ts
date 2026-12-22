import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { onTestFinished, expect, it, vi } from "vitest";
import { decodeImage, decodeImageToStorage } from "./index.js";

const source = (bytes: Uint8Array) => ({ size: bytes.length, read: vi.fn(async (position: number, length: number) => bytes.subarray(position, position + length)) });

// Authored 3x2 PseudoColor XWD with padded rows; ImageMagick 7.1.2-35 Q16-HDRI
// returns these original palette samples for -depth 16 -endian MSB rgba:.
const precisePalette = Buffer.from("0000006900000007000000020000000800000003000000020000000000000001000000200000000100000020000000080000000400000003000000000000000000000000000000080000010000000003000000030000000200000000000000000000000074696e790000000000123456789abc070000000001ffff000100800700000000020011fde8008107000001020002010000", "hex");
const precisePixels = [4660, 22136, 39612, 65535, 65535, 1, 128, 65535, 17, 65000, 129, 65535,
  17, 65000, 129, 65535, 65535, 1, 128, 65535, 4660, 22136, 39612, 65535];

it("preserves 16-bit XWD palette samples in buffered pixels", () => {
  const image = decodeImage(precisePalette);
  expect(image.data16).toEqual(new Uint16Array(precisePixels));
  expect(image.data).toEqual(Uint8Array.from(precisePixels, value => Math.round(value / 257)));
});

it("preserves 16-bit XWD palette samples in retained pixels", async () => {
  const signal = new AbortController().signal, fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const storage = new PagedStorage({ fs, cwd: "/", env: {}, signal });
  try {
    const image = await decodeImageToStorage(source(precisePalette), storage, signal);
    expect(image.storedData16).toBeDefined();
    expect(image.storedData16!.length).toBe(precisePixels.length);
    expect(await storage.read(image.storedData16!.position, precisePixels.length * 2))
      .toEqual(new Uint8Array(new Uint16Array(precisePixels).buffer));
    expect(await storage.read(image.position, precisePixels.length))
      .toEqual(Uint8Array.from(precisePixels, value => Math.round(value / 257)));
  } finally { await storage.close(); }
});

it("retains precise indexed samples across bounded chunks and padded rows", async () => {
  const width = 1025, stride = 1028, bytes = new Uint8Array(141 + stride * 2).fill(255);
  bytes.set(precisePalette.subarray(0, 141));
  const header = new DataView(bytes.buffer);
  header.setUint32(16, width); header.setUint32(48, stride);
  const expected = new Uint16Array(width * 2 * 4);
  for (let y = 0; y < 2; y++) for (let x = 0; x < width; x++) {
    const index = (x + y) % 3;
    bytes[141 + y * stride + x] = index;
    expected.set(precisePixels.slice(index * 4, index * 4 + 4), (y * width + x) * 4);
  }
  expect(decodeImage(bytes).data16).toEqual(expected);
  const signal = new AbortController().signal, fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const storage = new PagedStorage({ fs, cwd: "/", env: {}, signal }), retained = source(bytes);
  const write = vi.spyOn(storage, "write");
  try {
    storage.allocate(13);
    const image = await decodeImageToStorage(retained, storage, signal), expectedBytes = new Uint8Array(expected.buffer);
    for (let offset = 0; offset < expectedBytes.length; offset += 4096) {
      const chunk = expectedBytes.subarray(offset, offset + 4096);
      expect(await storage.read(image.storedData16!.position + offset, chunk.length)).toEqual(chunk);
    }
    expect(Math.max(...retained.read.mock.calls.map(([, length]) => length))).toBeLessThanOrEqual(4096);
    expect(Math.max(...write.mock.calls.map(([, chunk]) => chunk.length))).toBeLessThanOrEqual(4096);
  } finally { await storage.close(); }
});

