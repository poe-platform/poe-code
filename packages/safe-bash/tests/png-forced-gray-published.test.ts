import assert from "node:assert/strict";
import { test } from "node:test";
import { decodePngImage, encodePngImage, encodePngFromStorage, type RgbaImage } from "@poe-code/image-ast";

test("published image codec honors forced grayscale PNG depth in both encoders", async () => {
  const data = Uint8Array.from([0, 50, 125, 200, 255].flatMap(value => [value, value, value, 255]));
  const image: RgbaImage = { density: 72, width: 5, height: 1, data, channels: 1, space: "b-w", format: "png", depth: "uchar", bitsPerSample: 8, hasAlpha: false };
  const options = { pngColorType: 0 as const, pngBitDepth: 2 as const, onPngBitDepthFallback() { assert.fail("Forced grayscale must not warn"); } };
  const chunks: Uint8Array[] = [];
  for await (const chunk of encodePngFromStorage({ ...image, position: 0 }, {
    async read(position, length) { return data.subarray(position, position + length); },
    async write() { assert.fail("Encoder must not modify its source"); },
    allocate() { return assert.fail("Encoder must not allocate backing storage"); }
  }, new AbortController().signal, options)) chunks.push(chunk);
  for (const output of [encodePngImage(image, options), Buffer.concat(chunks)]) {
    assert.deepEqual([...output.subarray(24, 26)], [2, 0]);
    assert.deepEqual([...decodePngImage(output).data], [0, 170, 85, 0, 255].flatMap(value => [value, value, value, 255]));
  }
});
