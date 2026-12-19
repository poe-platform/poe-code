import {createMemoryFuseFileSystem} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {expect, it, onTestFinished, vi} from "vitest";
import {decodeTiffImage} from "./codecs/netpbm.js";
import {decodeTiffToStorage} from "./codecs/tiff-input-storage.js";

function fixture(width: number, bits?: number, truncate = false) {
  const height = 12, stride = bits === 8 ? width : Math.ceil(width / 8);
  const pixels = new Uint8Array(height * stride);
  const expected: number[] = [];
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const value = bits === 8 ? (x * 17 + y * 31) % 256 : (x + y) % 2 * 255;
      if (bits === 8) pixels[y * stride + x] = value;
      else pixels[y * stride + (x >>> 3)]! |= Number(value !== 0) << (7 - x % 8);
      expected.push(value, value, value, 255);
    }
    // Nonzero padding must not become pixels in the following row.
    if (bits !== 8 && width % 8) pixels[(y + 1) * stride - 1]! |= (1 << (8 - width % 8)) - 1;
  }
  const entries = [[256, width], [257, height], [259, 1], [262, 1], [273, 8], [278, height], [279, pixels.length - Number(truncate)]];
  if (bits !== undefined) entries.push([258, bits]);
  entries.sort((a, b) => a[0]! - b[0]!);
  const ifd = 8 + pixels.length, bytes = new Uint8Array(ifd + 2 + entries.length * 12 + 4), view = new DataView(bytes.buffer);
  bytes.set([73, 73, 42, 0]);
  view.setUint32(4, ifd, true);
  bytes.set(pixels, 8);
  view.setUint16(ifd, entries.length, true);
  entries.forEach(([tag, value], i) => {
    const at = ifd + 2 + i * 12;
    view.setUint16(at, tag!, true);
    view.setUint16(at + 2, 4, true);
    view.setUint32(at + 4, 1, true);
    view.setUint32(at + 8, value!, true);
  });
  return {bytes, expected, width, height};
}

for (const retained of [false, true]) {
  for (const width of [16, 13]) {
    it.each([undefined, 1, 8])(`decodes TIFF BitsPerSample=%s with width=${width}, retained=${retained}`, async bits => {
      const {bytes, expected, height} = fixture(width, bits), signal = new AbortController().signal;
      const fs = createMemoryFuseFileSystem();
      onTestFinished(() => fs.destroy());
      const storage = new PagedStorage({fs, cwd: "/", env: {}, signal});
      try {
        const image = retained
          ? await decodeTiffToStorage({size: bytes.length, async read(at, length) {return bytes.subarray(at, at + length);}}, storage, signal)
          : decodeTiffImage(bytes);
        expect(image).toMatchObject({width, height, bitsPerSample: bits ?? 1, channels: 1, hasAlpha: false});
        expect(Array.from("position" in image ? await storage.read(image.position, expected.length) : image.data)).toEqual(expected);
      } finally {await storage.close();}
    });
  }
  it.each([undefined, 1, 8])(`rejects short TIFF strips with BitsPerSample=%s, retained=${retained}`, async bits => {
    const {bytes} = fixture(13, bits, true), signal = new AbortController().signal;
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    const storage = new PagedStorage({fs, cwd: "/", env: {}, signal});
    try {
      await expect((async () => retained
        ? decodeTiffToStorage({size: bytes.length, async read(at, length) {return bytes.subarray(at, at + length);}}, storage, signal)
        : decodeTiffImage(bytes))()).rejects.toThrow("Truncated TIFF");
    } finally {await storage.close();}
  });
}

it("checks pixel limits and cancellation before allocating omitted-depth TIFF storage", async () => {
  const {bytes} = fixture(13), controller = new AbortController();
  const source = {size: bytes.length, read: vi.fn(async (at: number, length: number) => bytes.subarray(at, at + length))};
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const storage = new PagedStorage({fs, cwd: "/", env: {}, signal: controller.signal});
  const allocate = vi.spyOn(storage, "allocate");
  try {
    await expect(decodeTiffToStorage(source, storage, controller.signal, {limitInputPixels: 155})).rejects.toThrow("pixel limit");
    expect(allocate).not.toHaveBeenCalled();
    source.read.mockClear();
    const reason = new Error("cancel TIFF");
    controller.abort(reason);
    await expect(decodeTiffToStorage(source, storage, controller.signal)).rejects.toBe(reason);
    expect(source.read).not.toHaveBeenCalled();
    expect(allocate).not.toHaveBeenCalled();
  } finally {await storage.close();}
});
