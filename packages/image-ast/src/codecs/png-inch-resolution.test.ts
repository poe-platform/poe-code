import { expect, it } from "vitest";
import type { RgbaImage } from "../ast.js";
import { decodePngImage, encodePngImage, readPngMetadata } from "./png.js";
import { encodePngFromStorage } from "./png-storage.js";

// Recorded ImageMagick 7.1.2-35 pHYs values; inch Y uses an offset before division.
const cases = [
  { x: 71.25, y: 93.75, unit: "inch", expected: [2805, 3691, 1] },
  { x: 97, y: 143, unit: "inch", expected: [3818, 5630, 1] },
  { x: 150, y: 100, unit: "inch", expected: [5905, 3937, 1] },
  { x: 72, y: 96, unit: "inch", expected: [2834, 3779, 1] },
  { x: 41.25, y: 62.75, unit: "cm", expected: [4125, 6275, 1] },
  { x: 97, y: 143, unit: "cm", expected: [9700, 14300, 1] },
  { x: 3818, y: 5629, unit: "meter", expected: [3818, 5629, 1] },
  { x: 97, y: 143, unit: "unknown", expected: [97, 143, 0] },
  { x: 97, y: 143, unit: "cm", density: 93.75, expected: [3690, 3691, 1] }
] as const;

for (const retained of [false, true]) {
  it.each(cases)(`writes PNG resolution without changing pixels or working density (retained=${retained}): %j`, async ({ x, y, unit, expected, ...options }) => {
    const image: RgbaImage = {
      width: 5, height: 3,
      data: Uint8Array.from({ length: 60 }, (_, i) => i % 4 === 3 ? 255 : i * 43 % 256),
      format: "png", space: "srgb", channels: 3, depth: "uchar", hasAlpha: false,
      density: x, resolution: { x, y, unit }
    };
    const original = structuredClone(image);
    const chunks: Uint8Array[] = [];
    if (retained) {
      const storage = {
        allocate() { return 0; }, async write() {},
        async read(offset: number, length: number) { return image.data.slice(offset, offset + length); }
      };
      for await (const chunk of encodePngFromStorage({ ...image, position: 0 }, storage, new AbortController().signal, options)) chunks.push(chunk);
    } else chunks.push(encodePngImage(image, options));
    const output = Buffer.concat(chunks);
    const metadata = readPngMetadata(output);
    expect(metadata.properties?.["png:pHYs"]).toBe(`x_res=${expected[0]}, y_res=${expected[1]}, units=${expected[2]}`);
    expect(decodePngImage(output)).toMatchObject({ width: image.width, height: image.height, data: original.data });
    expect(image).toEqual(original);
  });
}
