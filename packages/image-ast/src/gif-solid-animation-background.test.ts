import { expect, it } from "vitest";
import type { RgbaImage } from "./ast.js";
import { decodeGifImage, encodeGifImage } from "./codecs/gif.js";
import { encodeGifFromStorage } from "./codecs/gif-storage.js";

// Recorded ImageMagick 7.1.2 behavior: the first solid frame's palette owns
// the screen background, including when -background names an absent color.
it.each([undefined, { r: 0, g: 0, b: 0, a: 255 }, { r: 255, g: 0, b: 0, a: 255 }])(
  "uses the first solid frame for buffered and stored GIF backgrounds (%j)", async backgroundColor => {
    const data = Uint8Array.from([[255, 0, 0, 255], [255, 0, 0, 255], [0, 0, 255, 255]].flatMap(pixel => Array.from({ length: 4 }, () => pixel).flat()));
    const image: RgbaImage = {
      width: 2, height: 6, pageHeight: 2, channels: 4, format: "raw",
      space: "srgb", depth: "uchar", density: 72, hasAlpha: false,
      data, backgroundColor, delay: [40, 0, 330], loop: 4
    };
    const chunks: Uint8Array[] = [];
    for await (const chunk of encodeGifFromStorage({ ...image, position: 0 }, {
      allocate() { throw new Error("unexpected allocation"); },
      async write() { throw new Error("unexpected write"); },
      async read(position, length) { return data.subarray(position, position + length); }
    }, new AbortController().signal)) chunks.push(chunk);
    const encoded = encodeGifImage(image);
    expect(Buffer.concat(chunks)).toEqual(Buffer.from(encoded));
    const offset = 13 + encoded[11]! * 3;
    expect([...encoded.subarray(offset, offset + 3)]).toEqual([255, 0, 0]);
    expect(decodeGifImage(encoded, { animated: true })).toMatchObject({
      data, width: 2, height: 6, delay: [40, 0, 330], loop: 4
    });
  }
);
