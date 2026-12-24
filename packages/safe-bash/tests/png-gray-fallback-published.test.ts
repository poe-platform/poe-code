import assert from "node:assert/strict";
import { test } from "node:test";
import { decodePngImage, encodePngImage, encodePngFromStorage, type RgbaImage } from "@poe-code/image-ast";

test("published PNG encoders omit invalid transparency after grayscale depth fallback", async () => {
  const data = Uint8Array.from([0, 1, 64, 127, 254, 255].flatMap(alpha => [51, 87, 141, alpha]));
  const image: RgbaImage = { density: 72, width: 3, height: 2, data, channels: 4, space: "srgb", format: "pam", depth: "uchar", bitsPerSample: 8, hasAlpha: true };
  const options = { pngColorType: 0 as const, pngBitDepth: 2 as const };
  const chunks: Uint8Array[] = [];
  for await (const chunk of encodePngFromStorage({ ...image, position: 0 }, {
    async read(position, length) { return data.subarray(position, position + length); },
    async write() { assert.fail("Encoder must not modify its source"); },
    allocate() { return assert.fail("Encoder must not allocate backing storage"); }
  }, new AbortController().signal, options)) chunks.push(chunk);
  for (const bytes of [encodePngImage(image, options), Buffer.concat(chunks)]) {
    const output = Buffer.from(bytes);
    assert.deepEqual([...output.subarray(24, 26)], [8, 2]);
    for (let offset = 8; offset < output.length; offset += output.readUInt32BE(offset) + 12) {
      assert.notEqual(output.toString("ascii", offset + 4, offset + 8), "tRNS");
    }
    assert.deepEqual(decodePngImage(output).data, data.map((value, index) => index % 4 === 3 ? 255 : value));
  }
});
