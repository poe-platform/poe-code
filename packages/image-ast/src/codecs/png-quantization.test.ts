import { expect, it, vi } from "vitest";
import type { RgbaImage } from "../ast.js";
import { decodePngImage, encodePngImage } from "./png.js";
import { encodePngFromStorage } from "./png-storage.js";

for (const retained of [false, true])
for (const pngInterlace of [false, true])
for (const options of [{ pngCoder: "png24" }, { pngCoder: "png32" }, { pngBitDepth: 8, pngColorType: 2 }, { pngCoder: "png48" }, { pngColorType: 3 }, { pngColorType: 3, pngBitDepth: 8 }] as const)
it(`rounds high-depth PNG samples (stored=${retained}, interlace=${pngInterlace}, ${JSON.stringify(options)})`, async () => {
  const data16 = Uint16Array.from({ length: 2051 * 4 }, (_, i) => [3545, 63579, 170, 65535][i % 4]!);
  data16.set([3545, 63579, 170, 0], 1028 * 4);
  data16.set([12345, 23456, 34567, 3545], 1029 * 4);
  const original = data16.slice();
  const data = Uint8Array.from(data16, value => value >>> 8);
  const image: RgbaImage = { width: 2051, height: 1, data, data16, bitsPerSample: 16, format: "png", space: "srgb", channels: 4, hasAlpha: true, depth: "ushort", density: 144, gamma: 0.45455 };
  const chunks: Uint8Array[] = [];
  if (retained) {
    const bytes = Buffer.concat([new Uint8Array(data16.buffer), data]);
    const read = vi.fn(async (offset: number, length: number) => bytes.slice(offset, offset + length));
    for await (const chunk of encodePngFromStorage({ ...image, position: data16.byteLength, storedData16: { position: 0, length: data16.length } }, { allocate() { return 0; }, async write() {}, read }, new AbortController().signal, { ...options, pngInterlace, density: 144 })) chunks.push(chunk);
    expect(read.mock.calls.every(([, length]) => length <= 4096)).toBe(true);
  } else chunks.push(encodePngImage(image, { ...options, pngInterlace, density: 144 }));
  const png = Buffer.concat(chunks);
  const deep = "pngCoder" in options && options.pngCoder === "png48";
  const indexed = "pngColorType" in options && options.pngColorType === 3;
  const alpha = "pngCoder" in options && options.pngCoder === "png32";
  expect([png[24], png[25]]).toEqual([deep ? 16 : indexed && !("pngBitDepth" in options) ? 2 : 8, indexed ? 3 : alpha ? 6 : 2]);
  const decoded = decodePngImage(png);
  // Recorded ImageMagick Q16-HDRI output retains three RGBA-distinct entries.
  if (indexed) expect(decoded.pngPalette?.bytes.length).toBe(9);
  const expected = deep ? original.slice() : Uint8Array.from(original, value => Math.round(value / 257));
  if (indexed) for (let i = 3; i < expected.length; i += 4) expected[i] = 255;
  else if (!alpha) for (let i = 3; i < expected.length; i += 4) expected[i] = i === 1029 * 4 + 3 ? (deep ? 65535 : 255) : 0;
  expect(deep ? decoded.data16 : decoded.data).toEqual(expected);
  expect(decoded.gamma).toBeCloseTo(image.gamma!);
  expect(decoded.density).toBeCloseTo(144, 0);
  expect(data16).toEqual(original);
  expect(data).toEqual(Uint8Array.from(original, value => value >>> 8));
});
