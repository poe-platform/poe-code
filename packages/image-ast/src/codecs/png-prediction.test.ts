import {inflateSync} from "node:zlib";
import {expect, it} from "vitest";
import {encodePngImage} from "./png.js";

it.each([
  [0, [10, 20, 30, 40, 50, 60, 70, 80]],
  [1, [10, 20, 30, 40, 40, 40, 40, 40]],
  [2, [9, 18, 27, 36, 45, 54, 63, 72]],
  [3, [10, 19, 29, 38, 43, 47, 52, 56]],
  [4, [9, 18, 27, 36, 40, 40, 40, 40]],
  [5, [9, 18, 27, 36, 40, 40, 40, 40]],
] as const)("stores PNG prediction %i with the established first-row policy", (prediction, second) => {
  const png = encodePngImage({width: 2, height: 2,
    data: Uint8Array.of(1, 2, 3, 4, 5, 6, 7, 8, 10, 20, 30, 40, 50, 60, 70, 80),
    format: "png", space: "srgb", channels: 4, depth: "uchar", density: 72, hasAlpha: true,
  }, {pngPrediction: prediction, pngColorType: 6, pngBitDepth: 8});
  const chunks: Uint8Array[] = [];
  for (let offset = 8; offset < png.length;) {
    const length = new DataView(png.buffer, png.byteOffset + offset, 4).getUint32(0);
    if (new TextDecoder().decode(png.subarray(offset + 4, offset + 8)) === "IDAT") chunks.push(png.subarray(offset + 8, offset + 8 + length));
    offset += length + 12;
  }
  expect([...inflateSync(Buffer.concat(chunks))]).toEqual([
    ...(prediction === 0 ? [0, 1, 2, 3, 4, 5, 6, 7, 8] : [1, 1, 2, 3, 4, 4, 4, 4, 4]),
    prediction === 5 ? 4 : prediction, ...second,
  ]);
});
