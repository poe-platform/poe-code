import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { expect, it, vi } from "vitest";
import { decodeImage, decodeImageToStorage, readImageMetadata, readImageMetadataFromSource } from "./index.js";
import fixture from "../../../tests/fixtures/media/palm-direct-input.json";

const input = () => new Uint8Array(Buffer.from(fixture.input, "base64"));
const source = (bytes: Uint8Array) => ({ size: bytes.length, read: vi.fn(async (position: number, length: number) => bytes.subarray(position, position + length)) });

it("reads RGB565 Palm metadata without scanning the raster", async () => {
  const bytes = input(), retained = source(bytes), metadata = readImageMetadata(bytes);
  expect(metadata).toMatchObject({ format: "palm", width: 64, height: 64, channels: 3, space: "srgb", depth: "uchar", bitsPerSample: 8, hasAlpha: false });
  expect(await readImageMetadataFromSource(retained, new AbortController().signal)).toEqual(metadata);
  expect(retained.read.mock.calls.reduce((sum, [, length]) => sum + length, 0)).toBeLessThanOrEqual(256);
});

for (const retained of [false, true]) {
  async function decode(bytes: Uint8Array) {
    if (!retained) return decodeImage(bytes);
    const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
    const storage = new PagedStorage({ fs, cwd: "/", env: {}, signal });
    try {
      const image = await decodeImageToStorage(source(bytes), storage, signal);
      return { ...image, data: await storage.read(image.position, image.width * image.height * 4) };
    } finally { await storage.close(); await fs.destroy(); }
  }

  it(`matches independently decoded RGB565 Palm samples (${retained})`, async () => {
    const image = await decode(input());
    expect(image).toMatchObject({ format: "palm", width: 64, height: 64 });
    for (const { x, y, rgba } of fixture.pixels) {
      expect([...image.data.subarray((y * 64 + x) * 4, (y * 64 + x + 1) * 4)]).toEqual(rgba);
    }
  });

  it(`reads big-endian direct colors and skips row padding (${retained})`, async () => {
    // RGB primaries, white, black, and an intermediate green distinguish scaling and byte order.
    const bytes = new Uint8Array(Buffer.from("00030002000804001001000000ff00000506050000000000f80007e0001fdeadffff00008410beef", "hex"));
    expect((await decode(bytes)).data).toEqual(Uint8Array.of(255,0,0,255, 0,255,0,255, 0,0,255,255, 255,255,255,255, 0,0,0,255, 132,130,132,255));
  });

  it(`rejects truncated direct-color headers, invalid channel widths and flags (${retained})`, async () => {
    for (const length of [16, 18, 23, input().length - 1]) await expect(decode(input().subarray(0, length))).rejects.toThrow("PALM");
    for (const [offset, value] of [[16,0], [17,5], [18,8], [6,0], [6,0x84], [5,127]] as const) {
      const bytes = input(); bytes[offset] = value;
      await expect(decode(bytes)).rejects.toThrow();
    }
  });
}

it("validates input and charges decoded storage before reading direct-color pixels", async () => {
  const bytes = input(), signal = new AbortController().signal;
  const quota = new Error("decoded quota"), storage = { allocate: vi.fn(() => { throw quota; }), read: vi.fn(async () => new Uint8Array()), write: vi.fn(async () => {}) };
  expect(() => decodeImage(bytes, { limitInputPixels: 4095 })).toThrow("pixel limit");
  await expect(decodeImageToStorage(source(bytes), storage, signal, { limitInputPixels: 4095 })).rejects.toThrow("pixel limit");
  await expect(decodeImageToStorage(source(bytes.subarray(0, -1)), storage, signal)).rejects.toThrow("PALM");
  expect(storage.allocate).not.toHaveBeenCalled();
  const retained = source(bytes);
  await expect(decodeImageToStorage(retained, storage, signal)).rejects.toBe(quota);
  expect(storage.allocate).toHaveBeenCalledWith(64 * 64 * 4);
  expect(storage.write).not.toHaveBeenCalled();
  expect(retained.read.mock.calls.every(([position]) => position === 0)).toBe(true);
});

it("bounds direct-color rows across borrowed pages and cancels during decoding", async () => {
  const width = 5001, bytes = new Uint8Array(24 + width * 2);
  bytes.set(input().subarray(0, 24));
  const view = new DataView(bytes.buffer); view.setUint16(0, width); view.setUint16(2, 1); view.setUint16(4, width * 2);
  for (let i = 0; i < width; i++) view.setUint16(24 + i * 2, [0xf800,0x07e0,0x001f][i % 3]!);
  const controller = new AbortController(), scratch = new Uint8Array(4096), output = new Uint8Array(width * 4);
  const retained = source(bytes);
  retained.read.mockImplementation(async (position, length) => {
    scratch.fill(0); scratch.set(bytes.subarray(position, position + length));
    return scratch.subarray(0, length);
  });
  const storage = { allocate: vi.fn(() => 0), read: async () => output,
    write: vi.fn(async (position: number, data: Uint8Array) => { output.set(data, position); }) };
  await decodeImageToStorage(retained, storage, controller.signal);
  expect(output).toEqual(Uint8Array.from(Array.from({ length: width }, (_, i) => [[255,0,0,255],[0,255,0,255],[0,0,255,255]][i % 3]!).flat()));
  expect(Math.max(...retained.read.mock.calls.map(([, length]) => length))).toBeLessThanOrEqual(4096);
  expect(Math.max(...storage.write.mock.calls.map(([, data]) => data.length))).toBeLessThanOrEqual(4096);
  const reason = new Error("cancelled during direct-color pixels");
  retained.read.mockImplementation(async (position, length) => {
    if (position >= 4096) controller.abort(reason);
    return bytes.subarray(position, position + length);
  });
  await expect(decodeImageToStorage(retained, storage, controller.signal)).rejects.toBe(reason);
  retained.read.mockClear();
  await expect(decodeImageToStorage(retained, storage, controller.signal)).rejects.toBe(reason);
  expect(retained.read).not.toHaveBeenCalled();
});
