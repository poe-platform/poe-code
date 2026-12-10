import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { readFileSync } from "node:fs";
import { onTestFinished, expect, it, vi } from "vitest";

import sharp from "./index.js";
import { readImageMetadataFromSource } from "./codecs/metadata-source.js";

const bytes = readFileSync(new URL("./fixtures/tiff/g4-multi.tiff", import.meta.url));
const signal = new AbortController().signal;
const source = { size: bytes.length, async read(position: number, length: number) { return bytes.subarray(position, position + length); } };

it("reads every Group4 page without scratch storage", async () => {
  const forbidden = vi.fn(() => { throw new Error("metadata allocated raster storage"); });
  const storage = { allocate: forbidden, read: forbidden, write: forbidden };
  for (const page of [0, 1, 2]) {
    const metadata = await readImageMetadataFromSource(source, signal, { page }, storage);
    expect(metadata).toMatchObject({ width: 3307, height: 4677, pages: 3, bitsPerSample: 1, tiffCompression: 4, orientation: 1, density: 400, resolution: { x: 400, y: 400, unit: "inch" } });
    expect(await sharp(bytes, { page }).metadata()).toEqual({...metadata, autoOrient: {width: metadata.width, height: metadata.height}});
    expect(sharp(bytes, { page }).metadataSync()).toEqual({...metadata, autoOrient: {width: metadata.width, height: metadata.height}});
  }
  expect(forbidden).not.toHaveBeenCalled();
});

for (const name of ["hopper.iccprofile.tif", "ExifTool.tif", "custom-dir-exif-gps.tiff", "16bit.MM.cropped.tif"]) {
  it(`preserves buffered and retained metadata for ${name}`, async () => {
    const input = readFileSync(new URL(`./fixtures/tiff/${name}`, import.meta.url));
    const metadata = await readImageMetadataFromSource({ size: input.length, async read(at, length) { return input.subarray(at, at + length); } }, signal);
    expect(await sharp(input).metadata()).toEqual({ ...metadata, autoOrient: { width: metadata.orientation! >= 5 ? metadata.height : metadata.width, height: metadata.orientation! >= 5 ? metadata.width : metadata.height } });
  });
}

it("keeps invalid page and directory rejection in metadata reads", async () => {
  for (const page of [-1, 3, 0.5]) {
    await expect(readImageMetadataFromSource(source, signal, { page })).rejects.toThrow("TIFF page");
    expect(() => sharp(bytes, { page }).metadataSync()).toThrow("page");
  }
  for (const offset of [bytes.length - 1, 0xffffffff]) {
    const input = new Uint8Array(bytes);
    new DataView(input.buffer).setUint32(4, offset, input[0] === 73);
    await expect(readImageMetadataFromSource({ size: input.length, async read(at, length) { return input.subarray(at, at + length); } }, signal)).rejects.toThrow("TIFF directory");
    expect(() => sharp(input).metadataSync()).toThrow("TIFF directory");
  }
});

it("skips corrupt pixel payloads only for metadata, retaining full decode validation", async () => {
  const input = sharp({ create: { width: 2, height: 2, channels: 3, background: "red" } }).tiff({ compression: "none" }).toBufferSync();
  const view = new DataView(input.buffer, input.byteOffset, input.byteLength), little = input[0] === 73, ifd = view.getUint32(4, little);
  for (let i = 0; i < view.getUint16(ifd, little); i++) {
    const entry = ifd + 2 + i * 12;
    if (view.getUint16(entry, little) === 273) view.setUint32(entry + 8, input.length + 1, little);
  }
  expect(sharp(input).metadataSync()).toMatchObject({ width: 2, height: 2 });
  await expect(readImageMetadataFromSource({ size: input.length, async read(at, length) { return input.subarray(at, at + length); } }, signal)).resolves.toMatchObject({ width: 2, height: 2 });
  expect(() => sharp(input).raw().toBufferSync()).toThrow("Truncated TIFF");
  const filesystem = createMemoryFuseFileSystem();
  onTestFinished(() => filesystem.destroy());
  await writeFuseFile(filesystem, "/bad.tiff", input);
  await expect(sharp("/bad.tiff", { filesystem: filesystem }).raw().toBuffer()).rejects.toThrow("Truncated TIFF");
});
