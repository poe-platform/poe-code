import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it, vi } from "vitest";
import sharp from "./index.js";
import { decodeImage, encodeImage } from "./codecs/index.js";
import { createGroup4Compressor } from "./codecs/tiff-group4.js";
import { decodeCcittFax } from "@poe-code/pdf-ast";


for (const width of [1, 7, 9, 23, 3001, 8193]) {
  it(`roundtrips odd width ${width}, buffered and retained output`, async () => {
    const height = 5;
    const data = Uint8Array.from({ length: width * height }, (_, i) => {
      const x = i % width, y = Math.floor(i / width);
      return y === 0 ? 255 : y === 1 ? 0 : y === 2 ? x % 2 * 255 : x < width / 2 ? 255 : 0;
    });
    const input = sharp(data, { raw: { width, height, channels: 1 } }).png().toBufferSync();
    const decoded = decodeImage(input), expected = decoded.data;
    for (const tiffFillOrder of ["msb", "lsb"] as const) {
      const bytes = encodeImage(decoded, { format: "tiff", tiffCompression: "ccittfax4", tiffRowsPerStrip: 2, tiffFillOrder, tiffEndian: "msb" }).data;
      expect(decodeImage(bytes).data).toEqual(expected);
    }
    for (const retained of [false, true]) {
      const filesystem = createMemoryFuseFileSystem();
      onTestFinished(() => filesystem.destroy());
      await writeFuseFile(filesystem, "/in.png", input);
      const image = retained ? sharp("/in.png", { filesystem: filesystem }) : sharp(input);
      image.tiff({ compression: "ccittfax4" });
      const bytes = retained ? (await image.toFile("/out.tif"), await readFuseFile(filesystem, "/out.tif")) : image.toBufferSync();
      expect(decodeImage(bytes).data).toEqual(expected);
    }
  });
}
it("bounds chunks across long runs and caller input boundaries", () => {
  for (const value of [0, 255]) {
    const compressor = createGroup4Compressor(100001);
    const chunks: Uint8Array[] = [];
    for (let i = 0; i < 100; i++) chunks.push(...compressor.push(new Uint8Array(1000).fill(value)));
    chunks.push(...compressor.push(Uint8Array.of(value), true));
    expect(chunks.every(chunk => chunk.length <= 4096)).toBe(true);
    const bytes = Uint8Array.from(chunks.flatMap(chunk => Array.from(chunk)));
    const decoded = decodeCcittFax(bytes, { Columns: 100001, Rows: 1, K: -1, BlackIs1: true });
    expect(decoded.slice(0, -1).every(byte => byte === (value === 0 ? 255 : 0))).toBe(true);
  }
});
it("rejects invalid dimensions and incomplete rows", () => {
  for (const width of [0, -1, 1.5, Infinity, 0x100000000]) expect(() => createGroup4Compressor(width)).toThrow(RangeError);
  expect(() => [...createGroup4Compressor(3).push(Uint8Array.of(0), true)]).toThrow("Incomplete Group4 row");
});

it("propagates retained scratch limits and cancellation without reading whole rows", async () => {
  const { encodeTiffFromStorage } = await import("./codecs/tiff-storage.js");
  const decoded = decodeImage(sharp({ create: { width: 8193, height: 2, channels: 3, background: "white" } }).png().toBufferSync());
  const { data, ...meta } = decoded;
  const reason = new Error("scratch byte limit");
  const storage = {
    read: vi.fn(async (position: number, length: number) => data.slice(position, position + length)),
    allocate() { throw reason; },
    async write() { throw reason; }
  };
  const controller = new AbortController();
  const stream = encodeTiffFromStorage({ ...meta, position: 0 }, storage, controller.signal, { tiffCompression: "ccittfax4" });
  await expect(stream.next()).rejects.toBe(reason);
  expect(storage.read.mock.calls.every(([, length]) => length <= 4096)).toBe(true);
  storage.read.mockClear();
  controller.abort(reason);
  await expect(encodeTiffFromStorage({ ...meta, position: 0 }, storage, controller.signal, { tiffCompression: "ccittfax4" }).next()).rejects.toBe(reason);
  expect(storage.read).not.toHaveBeenCalled();
});
