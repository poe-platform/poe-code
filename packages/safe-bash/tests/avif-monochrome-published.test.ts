import assert from "node:assert/strict";
import { test } from "node:test";
import { encodeHeifImage, encodeHeifFromStorage, readHeifMetadata, decodeHeifImage, type RgbaImage } from "@poe-code/image-ast";

test("published image codec preserves opaque grayscale AVIF in both encoders", async () => {
  const data = Uint8Array.from({ length: 8 * 6 * 4 }, (_, i) => i % 4 === 3 ? 255 : 137);
  const image: RgbaImage = { density: 72, width: 8, height: 6, data, channels: 1, space: "b-w", format: "pam", depth: "uchar", hasAlpha: false };
  const options = { format: "avif", quality: 75 } as const;
  const chunks: Uint8Array[] = [];
  for await (const chunk of encodeHeifFromStorage({ ...image, position: 0 }, {
    async read(position, length) { return data.subarray(position, position + length); },
    async write() { assert.fail("Encoder must not modify its source"); },
    allocate() { return assert.fail("Encoder must not allocate backing storage"); }
  }, new AbortController().signal, options)) chunks.push(chunk);
  for (const output of [encodeHeifImage(image, options), Buffer.concat(chunks)]) {
    assert.equal(readHeifMetadata(output).channels, 1);
    const decoded = decodeHeifImage(output);
    assert.deepEqual([decoded.width, decoded.height, decoded.hasAlpha], [8, 6, false]);
    assert.equal(decoded.data[0], decoded.data[1]);
    assert.equal(decoded.data[1], decoded.data[2]);
  }
});
