import assert from "node:assert/strict";
import {test} from "node:test";
import {decodePngToStorage, encodePngImage, type ImageByteStorage} from "../src/image-ast.js";

test("bundled PNG decoding fits pixels plus one scratch row", async () => {
  const width = 1031, height = 5;
  const pixels = Uint8Array.from({length: width * height * 4}, (_, i) => (i * 73 + Math.floor(i / (width * 4))) & 255);
  const bytes = encodePngImage({ density: 72,width, height, data: pixels, channels: 4, space: "srgb", format: "png", depth: "uchar", hasAlpha: true}, {pngColorType: 6, pngBitDepth: 8});
  const data = new Uint8Array(pixels.length + width * 4);
  let end = 0;
  const storage: ImageByteStorage = {
    allocate(length) {
      const position = end; end += length;
      assert.ok(end <= data.length, "PNG decoding exceeded the scratch quota");
      return position;
    },
    async read(position, length) {assert.ok(length <= 4096); return data.subarray(position, position + length);},
    async write(position, bytes) {assert.ok(bytes.length <= 4096); data.set(bytes, position);}
  };
  const source = {size: bytes.length, async read(position: number, length: number) {
    assert.ok(length <= 4096); return bytes.subarray(position, position + length);
  }};
  const image = await decodePngToStorage(source, storage, new AbortController().signal);
  assert.deepEqual(data.slice(image.position, image.position + pixels.length), pixels);
  assert.equal(end, data.length);
});
