import { expect, it } from "vitest";
import { encodeTiffImage, readTiffHeader, decodeTiffImage } from "./codecs/netpbm.js";
import { encodeTiffFromStorage } from "./codecs/tiff-storage.js";
import type { RgbaImage } from "./ast.js";

// TIFF CIELab wraps signed a/b samples. These normalized channels follow
// the existing decoder contract: a/b use a half-offset and a 255/65535 range.
it.each([
  { depth: 8 }, { depth: 16 },
  { depth: 16, tiffCompression: "lzw", tiffPlanar: true },
  { depth: 8, tiffCompression: "deflate", tiffTile: { width: 16, height: 16 } },
] as const)("writes Lab TIFF samples and alpha in both encoders: %j", async ({ depth, ...encoding }) => {
  const width = 513, max = depth === 8 ? 255 : 65535;
  const image: RgbaImage & { magickColorspace: "CIELab" } = {
    width, height: 1, data: new Uint8Array(width * 4).fill(128),
    data16: new Uint16Array(width * 4).fill(32768),
    hueSamples: Float64Array.from({ length: width * 4 }, (_, i) => [0.5, 0.25, 0.75, 0.5][i % 4]!),
    magickColorspace: "CIELab", format: "tiff", space: "srgb", channels: 4,
    depth: "ushort", density: 72, hasAlpha: true,
  };
  let allocated = width * 44;
  const memory = new Uint8Array(allocated + 65536);
  memory.set(image.data);
  memory.set(new Uint8Array(image.data16!.buffer), width * 4);
  memory.set(new Uint8Array(image.hueSamples!.buffer), width * 12);
  const storage = {
    allocate(length: number) { const position = allocated; allocated += length; return position; },
    async read(position: number, length: number) { return memory.slice(position, position + length); },
    async write(position: number, bytes: Uint8Array) { memory.set(bytes, position); },
  };
  const options = { ...encoding, tiffIntegerDepth: depth, tiffEndian: "msb" as const };
  const buffered = encodeTiffImage(image, options);
  const chunks: Uint8Array[] = [];
  for await (const chunk of encodeTiffFromStorage({ ...image, position: 0, storedData16: { position: width * 4, length: width * 8 }, storedHueSamples: width * 12 }, storage, new AbortController().signal, options)) chunks.push(chunk);
  const retained = new Uint8Array(Buffer.concat(chunks));
  expect(retained).toEqual(buffered);
  expect(readTiffHeader(buffered)).toMatchObject({ photometric: 8, bitsPerSample: depth });
  if (!("tiffCompression" in encoding)) {
  const pixel = depth === 8 ? Array.from(buffered.slice(8, 12))
    : Array.from({ length: 4 }, (_, i) => new DataView(buffered.buffer).getUint16(8 + i * 2));
  expect(pixel).toEqual(depth === 8 ? [128, 191, 64, 128] : [32768, 49151, 16384, 32768]);
  }
  const decoded = decodeTiffImage(buffered);
  expect(decoded).toMatchObject({ magickColorspace: "CIELab", hasAlpha: true });
  for (const offset of [0, 512 * 4]) [0.5, 0.25, 0.75, 0.5].forEach((value, channel) =>
    expect(Math.abs(decoded.hueSamples![offset + channel]! - value)).toBeLessThanOrEqual(1 / max));
  expect(image.hueSamples![1]).toBe(0.25);
});
