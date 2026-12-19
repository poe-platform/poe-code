import { expect, it, onTestFinished, vi } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import sharp from "./index.js";
import { decodeImage, detectImageFormat, readImageMetadata } from "./codecs/index.js";
import { readImageMetadataFromSource } from "./codecs/metadata-source.js";
import { decodeImageToStorage } from "./codecs/source-decode.js";

// Lossless 16 × 12 JP2 image, including its ISO/IEC 15444-1 signature box.
const jp2 = Buffer.from("AAAADGpQICANCocKAAAAFGZ0eXBqcDIgAAAAAGpwMiAAAAAtanAyaAAAABZpaGRyAAAADAAAABAAAwcHAAAAAAAPY29scgEAAAAAABAAAAGaanAyY/9P/1EALwAAAAAAEAAAAAwAAAAAAAAAAAAAABAAAAAMAAAAAAAAAAAAAwcBAQcBAQcBAf9SAAwAAAABAAMEBAAB/1wADUBASEhQSEhQSEhQ/2QAJQABQ3JlYXRlZCBieSBPcGVuSlBFRyB2ZXJzaW9uIDIuNS4z/5AACgAAAAABGQAB/5PfgDAEtto0kFffgDgHicyUUf9/34AwB22EtcB3z8AWfgBw+0DABLYWQA4ELRMAAuPH2gsD5AUA+EII8DNAyAXMBX/H2gsfaBwfUBgLSulhXwY98QV878/AJj7QuH2g4BTQ2BG8QsF+vwxdGt6JqE4AZKW/EsV0vGecU8faEQPkCwD4QxAvd/y7Wpg/C2Zz3AsR8d/H2g8faEwfUDATYvMtip6vC2Z6y47deRf3EfoAFIN/z8AqPtCYfaCAI5/NOiCqODEXHwnGyT9X4XOY3yOhkO/H2hED5A0A+EMhbb8yzC/WVwcWi3sZfyL3P8faER9oVB9QICQnaOhPhnOpBxaLe12ZaPlcbyL3Ux//2Q==", "base64");
const unsupported = "Input buffer contains unsupported image format";

it("rejects JP2 as unsupported before the buffered WBMP fallback", () => {
  for (const read of [detectImageFormat, readImageMetadata, decodeImage]) {
    expect(() => read(jp2)).toThrow(unsupported);
  }
});

it("rejects retained JP2 using only the bounded header without pixel allocation", async () => {
  const read = vi.fn(async (offset: number, length: number) => {
    expect(offset).toBe(0);
    expect(length).toBeLessThanOrEqual(138);
    return jp2.subarray(offset, offset + length);
  });
  const source = { size: jp2.length, read };
  const storage = { allocate: vi.fn(() => 0), read: vi.fn(async () => new Uint8Array()), write: vi.fn(async () => {}) };
  const signal = new AbortController().signal;
  await expect(readImageMetadataFromSource(source, signal)).rejects.toThrow(unsupported);
  await expect(decodeImageToStorage(source, storage, signal)).rejects.toThrow(unsupported);
  expect(read).toHaveBeenCalledTimes(2);
  expect(storage.allocate).not.toHaveBeenCalled();
  expect(storage.write).not.toHaveBeenCalled();
});

it.each(["image.jpeg2000", "image.bin"])("rejects metadata and PNG conversion for %s", async name => {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  await writeFuseFile(fs, "/" + name, jp2);
  await expect(sharp("/" + name, { filesystem: fs }).metadata()).rejects.toThrow(unsupported);
  await expect(sharp("/" + name, { filesystem: fs }).png().toBuffer()).rejects.toThrow(unsupported);
});

it("honors cancellation before reading a JP2 header", async () => {
  const controller = new AbortController();
  controller.abort(new Error("cancelled"));
  const read = vi.fn(async () => jp2);
  await expect(readImageMetadataFromSource({ size: jp2.length, read }, controller.signal)).rejects.toThrow("cancelled");
  expect(read).not.toHaveBeenCalled();
});
