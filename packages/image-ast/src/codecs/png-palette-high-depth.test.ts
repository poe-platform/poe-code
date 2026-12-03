import { expect, it } from "vitest";
import type { RgbaImage } from "../ast.js";
import { decodePngImage, encodePngImage } from "./png.js";
import { encodePngFromStorage } from "./png-storage.js";

for (const retained of [false, true])
for (const channel of [0, 1, 2, 3])
it.each([256, 257])(`counts original 16-bit colors before indexed encoding, retained=${retained}, channel=${channel}, colors=%i`, async colors => {
  // Repeat colors across storage windows; only low sample bits distinguish them.
  const width = colors * 8;
  const data16 = new Uint16Array(width * 4).fill(65535);
  for (let pixel = 0; pixel < width; pixel++) data16[pixel * 4 + channel] = 32768 + Math.floor(pixel / 8);
  const original = data16.slice();
  const data = Uint8Array.from(data16, value => Math.round(value / 257));
  const image: RgbaImage = { width, height: 1, data, data16, bitsPerSample: 16, format: "png", space: "srgb", channels: 4, hasAlpha: true, depth: "ushort", density: 72 };
  const chunks: Uint8Array[] = [];
  const encode = async () => {
    if (retained) {
      const bytes = Buffer.concat([data, new Uint8Array(data16.buffer)]);
      const storage = { allocate() { return 0; }, async write() {}, async read(offset: number, length: number) { return bytes.subarray(offset, offset + length); } };
      for await (const chunk of encodePngFromStorage({ ...image, position: 0, storedData16: { position: data.length, length: data16.length } }, storage, new AbortController().signal, { pngColorType: 3 })) chunks.push(chunk);
    } else chunks.push(encodePngImage(image, { pngColorType: 3 }));
  };
  if (colors > 256) {
    await expect(encode()).rejects.toThrow("Cannot write PNG8 or color-type 3; colormap is NULL");
    expect(chunks).toEqual([]);
  } else {
    await encode();
    const decoded = decodePngImage(Buffer.concat(chunks));
    expect(decoded.data).toEqual(data.map((value, i) => i % 4 === 3 ? 255 : value));
  }
  expect(data16).toEqual(original);
});
