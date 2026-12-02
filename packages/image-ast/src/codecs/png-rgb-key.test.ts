import { expect, it, vi } from "vitest";
import type { RgbaImage } from "../ast.js";
import { decodePngImage, encodePngImage } from "./png.js";
import { encodePngFromStorage } from "./png-storage.js";

for (const retained of [false, true])
for (const options of [{ pngCoder: "png24" }, { pngCoder: "png48" }, { pngColorType: 2 }] as const)
it.each([
  { name: "first transparent color and opaque collision", pixels: [10,20,30,0,10,20,30,255,40,50,60,0], alpha: [0,0,255], key: [10,20,30] },
  { name: "partial collision", pixels: [10,20,30,0,10,20,30,1,40,50,60,128], alpha: [0,0,255], key: [10,20,30] },
  { name: "opaque", pixels: [10,20,30,255], alpha: [255] },
  { name: "partial only", pixels: [0,0,0,128,40,50,60,128], alpha: [0,255], key: [0,0,0] },
  { name: "force opaque", pixels: [10,20,30,0], alpha: [255], forceOpaque: true },
  { name: "excluded transparency", pixels: [10,20,30,0], alpha: [255], pngExcludeChunks: ["tRNS"] },
])(`RGB key (stored=${retained}, ${JSON.stringify(options)}): $name`, async test => {
  const data = Uint8Array.from(test.pixels);
  const image: RgbaImage = { width: data.length / 4, height: 1, data, format: "png", space: "srgb", channels: 4, hasAlpha: true, depth: "uchar", density: 72 };
  const encoding = { ...options, forceOpaque: test.forceOpaque, pngExcludeChunks: test.pngExcludeChunks };
  const chunks: Uint8Array[] = [];
  const read = vi.fn(async (offset: number, length: number) => data.slice(offset, offset + length));
  if (retained) {
    for await (const chunk of encodePngFromStorage({ ...image, position: 0 }, { allocate() { return 0; }, async write() {}, read }, new AbortController().signal, encoding)) chunks.push(chunk);
    expect(read.mock.calls.every(([, length]) => length <= 4096)).toBe(true);
  } else chunks.push(encodePngImage(image, encoding));
  const output = Buffer.concat(chunks);
  const depth = "pngCoder" in options && options.pngCoder === "png48" ? 16 : 8;
  expect([output[24], output[25]]).toEqual([depth, 2]);
  const keys: number[][] = [];
  for (let offset = 8; offset < output.length; offset += output.readUInt32BE(offset) + 12) {
    if (output.toString("ascii", offset + 4, offset + 8) === "tRNS") keys.push([0,2,4].map(channel => output.readUInt16BE(offset + 8 + channel)));
  }
  expect(keys).toEqual(test.key ? [test.key.map(value => value * (depth === 16 ? 257 : 1))] : []);
  const expected = data.slice();
  test.alpha.forEach((value, index) => { expected[index * 4 + 3] = value; });
  expect(decodePngImage(output).data).toEqual(expected);
  expect(data).toEqual(Uint8Array.from(test.pixels));
});

for (const retained of [false, true])
it(`keeps a 16-bit key beyond the first storage window (stored=${retained})`, async () => {
  const data16 = new Uint16Array(1030 * 4).fill(65535);
  data16.set([12345, 23456, 34567, 0], 1028 * 4);
  data16.set([12345, 23456, 34567, 1], 1029 * 4);
  const data = Uint8Array.from(data16, value => Math.round(value / 257));
  const image: RgbaImage = { width: 1030, height: 1, data, data16, bitsPerSample: 16, format: "png", space: "srgb", channels: 4, hasAlpha: true, depth: "ushort", density: 72 };
  const chunks: Uint8Array[] = [];
  if (retained) {
    const bytes = new Uint8Array(data16.buffer);
    const read = vi.fn(async (offset: number, length: number) => bytes.slice(offset, offset + length));
    for await (const chunk of encodePngFromStorage({ ...image, position: bytes.length, storedData16: { position: 0, length: data16.length } }, { allocate() { return 0; }, async write() {}, read }, new AbortController().signal, { pngCoder: "png48" })) chunks.push(chunk);
    expect(read.mock.calls.every(([, length]) => length <= 4096)).toBe(true);
  } else chunks.push(encodePngImage(image, { pngCoder: "png48" }));
  const decoded = decodePngImage(Buffer.concat(chunks));
  const expected = data16.slice();
  expected[1029 * 4 + 3] = 0;
  expect(decoded.data16).toEqual(expected);
});
