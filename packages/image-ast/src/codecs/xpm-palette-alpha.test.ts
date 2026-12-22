import { expect, it } from "vitest";
import type { RgbaImage } from "../ast.js";
import { encodeXpmFromStorage, encodeXpmImage } from "./xpm-output.js";

it.each([
  { alphas: [43, 212], transparent: 1 },
  { alphas: [212, 43], transparent: 0 },
  { alphas: [0, 255], transparent: 0 },
  { alphas: [43, 43], transparent: 0 },
  { alphas: [255, 255], transparent: -1 }
])("selects one native XPM transparent palette entry for $alphas", async ({ alphas, transparent }) => {
  const image: RgbaImage = {
    width: 3, height: 2, format: "raw", space: "srgb", channels: 4,
    depth: "uchar", density: 72, hasAlpha: true, isPalette: true,
    indexedColors: [alphas[0]! * 0x1000000 + 0x02fd00, alphas[1]! * 0x1000000 + 0x7380c0],
    pngIndices: Uint8Array.of(0, 0, 0, 0, 1, 1),
    data: Uint8Array.from([...Array.from({ length: 4 }, () => [2, 253, 0, alphas[0]!]).flat(),
      115, 128, 192, alphas[1]!, 115, 128, 192, alphas[1]!])
  };
  const expected = encodeXpmImage(image);
  expect(new TextDecoder().decode(expected)).toContain(
    `"  c ${transparent === 0 ? "None" : "#02FD00"}",\n". c ${transparent === 1 ? "None" : "#7380C0"}",\n/* pixels */\n"   ",\n" .."`
  );
  const chunks: Uint8Array[] = [];
  for await (const chunk of encodeXpmFromStorage({ ...image, position: 0,
    storedPngIndices: { position: image.data.length, width: image.width, height: image.height } }, {
    allocate() { throw new Error("Unexpected allocation"); },
    async read(position, length) {
      return position >= image.data.length
        ? image.pngIndices!.slice(position - image.data.length, position - image.data.length + length)
        : image.data.slice(position, position + length);
    },
    async write() { throw new Error("Unexpected write"); }
  }, new AbortController().signal)) chunks.push(chunk);
  expect(Buffer.concat(chunks)).toEqual(Buffer.from(expected));
});
