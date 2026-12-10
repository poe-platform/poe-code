import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";

import sharp from "./index.js";
import { decodeTiffImage, encodeTiffImage } from "./codecs/netpbm.js";
import { encodeTiffFromStorage } from "./codecs/tiff-storage.js";
import { decodeImage } from "./codecs/index.js";

for (const compression of ["none", "lzw", "deflate", "packbits", "jpeg"] as const) {
 it.each([1, 3, 4] as const)(`preserves ${compression} TIFF across buffered and retained SDK output with %i channels`, async channels => {
  let seed = 12345;
  const pixels = Uint8Array.from({length: 137 * 101 * channels}, () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed >>> 24; });
  const input = sharp(pixels, {raw: {width: 137, height: 101, channels}}).png().toBufferSync();
  const filesystem = createMemoryFuseFileSystem();
  onTestFinished(() => filesystem.destroy());
  await writeFuseFile(filesystem, "/in.png", input);
  const buffered = sharp(input).tiff({compression}).toBufferWithObjectSync();
  const info = await sharp("/in.png", {filesystem:filesystem}).tiff({compression}).toFile("/out.tif");
  const stored = await readFuseFile(filesystem, "/out.tif");
  expect(stored).toEqual(buffered.data);
  expect(info).toEqual(buffered.info);
  expect(info.channels).toBe(compression === "jpeg" ? Math.min(channels, 3) : channels);
  const decoded = decodeTiffImage(stored);
  expect([decoded.width, decoded.height]).toEqual([137, 101]);
  if (compression !== "jpeg") expect(decoded.data).toEqual(decodeImage(input).data);
  const retained = await sharp("/out.tif", {filesystem:filesystem}).raw().toBuffer();
  expect(retained).toEqual(sharp(stored).raw().toBufferSync());
 });
 it(`links multiple ${compression} TIFF pages`, () => {
  const page = decodeImage(sharp({create:{width:17,height:13,channels:3,background:"red"}}).png().toBufferSync());
  const bytes = encodeTiffImage({...page, tiffPages:[page,page]}, {tiffCompression:compression});
  const view = new DataView(bytes.buffer), first = view.getUint32(4,true);
  const second = view.getUint32(first+2+view.getUint16(first,true)*12,true);
  expect(second).toBeGreaterThan(first);
  expect(view.getUint32(second+2+view.getUint16(second,true)*12,true)).toBe(0);
  const single = bytes.slice();new DataView(single.buffer).setUint32(4,second,true);
  expect(decodeTiffImage(single).data).toEqual(decodeTiffImage(bytes).data);
 });
}

for (const space of ["b-w", "grey16"] as const) {
 it.each([
  { tiffRowsPerStrip: 3 },
  { tiffTile: { width: 16, height: 16 }, tiffBig: true },
  { tiffRowsPerStrip: 4, tiffEndian: "msb" as const }
 ])(`preserves ${space} JPEG strips and tiles across encoders with alpha discarded (%j)`, async options => {
  const width = 19, height = 9;
  const data = Uint8Array.from({length: width * height * 4}, (_, i) => i % 4 === 3 ? 128 : 85);
  const image = {width, height, data, space, hasAlpha: true, format: "tiff" as const, channels: 2 as const, depth: "uchar" as const, density: 72};
  const encoding = {...options, tiffCompression: "jpeg" as const, quality: 100};
  const buffered = encodeTiffImage(image, encoding);
  const memory = new Uint8Array(2 ** 20);
  memory.set(data);
  let end = data.length;
  const storage = {
   allocate(length: number) { const at = end; end += length; return at; },
   async read(at: number, length: number) { return memory.slice(at, at + length); },
   async write(at: number, bytes: Uint8Array) { memory.set(bytes, at); }
  };
  const parts: Uint8Array[] = [];
  for await (const part of encodeTiffFromStorage({...image, position: 0}, storage, new AbortController().signal, encoding)) parts.push(part);
  expect(new Uint8Array(Buffer.concat(parts))).toEqual(buffered);
  const decoded = decodeTiffImage(buffered);
  expect(decoded.channels).toBe(1);
  expect(decoded.hasAlpha).toBe(false);
  // JPEG composites translucent pixels onto white.
  for (let i = 0; i < decoded.data.length; i++) expect(decoded.data[i]).toBeCloseTo(i % 4 === 3 ? 255 : 170, -1);
 });
}
