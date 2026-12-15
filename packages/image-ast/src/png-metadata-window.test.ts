import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { deflateSync } from "node:zlib";
import { expect, it, onTestFinished, vi } from "vitest";
import { withImageSource } from "./image-source.js";
import { makeChunk, PNG_SIGNATURE } from "./codecs/png-chunks.js";
import { readImageMetadataFromSource } from "./codecs/metadata-source.js";
import { readPngMetadata, decodePngImage } from "./codecs/png.js";
import { readPngMetadataFromSource, decodePngToStorage } from "./codecs/png-storage.js";
import { PagedStorage } from "@poe-code/safe-fs/storage";

function png(extra: Uint8Array[] = [], data = deflateSync(Uint8Array.of(0, 255, 0, 0, 255))) {
  return Buffer.concat([
    PNG_SIGNATURE,
    makeChunk("IHDR", Uint8Array.of(0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0)),
    ...extra, makeChunk("IDAT", data), makeChunk("IEND", new Uint8Array())
  ]);
}

it("retains international text keys during a single metadata traversal", async () => {
  const bytes = png([
    makeChunk("tEXt", Buffer.from("Legacy\0old")),
    makeChunk("iTXt", Buffer.from("International\0\0\0\0\0hello 世界")),
    makeChunk("zTXt", Buffer.concat([Buffer.from("Zipped\0\0"), deflateSync("old compressed")]))
  ]);
  const read = vi.fn(async (position: number, length: number) => bytes.slice(position, position + length));
  const metadata = await readPngMetadataFromSource({ size: bytes.length, read }, new AbortController().signal);
  expect(metadata).toEqual(readPngMetadata(bytes));
  expect(metadata.pngInternationalTextKeys).toEqual(["International"]);
  expect(metadata.properties).toMatchObject({ Legacy: "old", International: "hello 世界", Zipped: "old compressed" });
  expect(read.mock.calls.filter(([, length]) => length === 8)).toHaveLength(7); // signature and six chunk headers
});

it("skips a large IDAT payload with bounded read-ahead", async () => {
  // A stored zlib block keeps the encoded payload large without any native reference tool.
  const bytes = png([], deflateSync(new Uint8Array(2 * 1024 * 1024), { level: 0 }));
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  await writeFuseFile(fs, "/in.png", bytes);
  const read = vi.spyOn(fs, "read"), signal = new AbortController().signal;
  const metadata = await withImageSource("/in.png", fs, signal, source => readImageMetadataFromSource(source, signal));
  expect(metadata).toEqual(readPngMetadata(bytes));
  expect(metadata).toMatchObject({ width: 1, height: 1, format: "png" });
  expect(read.mock.calls).toHaveLength(2);
  expect(read.mock.calls.reduce((sum, call) => sum + call[3], 0)).toBeLessThanOrEqual(8192);
  expect(read.mock.calls.every(call => call[2] === 0n || call[2] >= BigInt(bytes.length - 16))).toBe(true);
});

it.each(["tEXt", "iTXt", "auDt"])("preserves %s CRC warnings and discards its corrupt metadata", async type => {
  const corrupt = makeChunk(type, Buffer.from(type === "iTXt" ? "Comment\0\0\0\0\0bad" : "Comment\0bad"));
  corrupt[corrupt.length - 1]! ^= 1;
  const bytes = png([corrupt]), fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  await writeFuseFile(fs, "/in.png", bytes);
  const signal = new AbortController().signal;
  const metadata = await withImageSource("/in.png", fs, signal, source => readPngMetadataFromSource(source, signal));
  expect(metadata).toEqual(readPngMetadata(bytes));
  expect(metadata.decodeWarnings).toEqual([`PNG ${type} CRC mismatch`]);
  expect(metadata.properties?.Comment).toBeUndefined();
  if (type === "iTXt") expect(metadata.pngInternationalTextKeys).toEqual(["Comment"]);
});

it.each(["IHDR", "IDAT", "IEND"])("keeps full raster %s CRC validation with a populated source window", async type => {
  const bytes = png();
  for (let position = 8; position < bytes.length;) {
    const length = bytes.readUInt32BE(position);
    if (bytes.toString("ascii", position + 4, position + 8) === type) bytes[position + 8 + length]! ^= 1;
    position += length + 12;
  }
  const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
  onTestFinished(() => fs.destroy());
  await writeFuseFile(fs, "/in.png", bytes);
  const storage = new PagedStorage({ fs, cwd: "/", env: {}, signal });
  onTestFinished(() => storage.close());
  expect(() => decodePngImage(bytes)).toThrow(`PNG ${type} CRC mismatch`);
  await expect(withImageSource("/in.png", fs, signal, async source => {
    await readPngMetadataFromSource(source, signal);
    return decodePngToStorage(source, storage, signal);
  })).rejects.toThrow(`PNG ${type} CRC mismatch`);
});
