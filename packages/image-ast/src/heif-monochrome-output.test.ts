import { expect, it } from "vitest";
import type { RgbaImage } from "./ast.js";
import { decodeHeifImage, encodeHeifImage, readHeifMetadata } from "./codecs/heif.js";
import { encodeHeifFromStorage } from "./codecs/heif-storage.js";

for (const [width, depth] of [[9, 8], [9, 10], [1025, 12]] as const) {
  it(`preserves grayscale samples across ${depth}-bit AVIF rows of width ${width}`, async () => {
    const data16 = Uint16Array.from({ length: width * 2 * 4 }, (_, i) =>
      i % 4 === 3 ? 65535 : (Math.floor(i / 4) * 337 % 65536) >>> (16 - depth) << (16 - depth));
    const image: RgbaImage = { width, height: 2, data: Uint8Array.from(data16, value => Math.round(value / 257)),
      ...(depth > 8 ? { data16 } : {}), format: "pam", space: "b-w", channels: 1, hasAlpha: false,
      density: 72, depth: depth > 8 ? "ushort" : "uchar", bitsPerSample: depth };
    const options = { format: "avif", lossless: true } as const;
    const buffered = encodeHeifImage(image, options);
    const backing = depth > 8 ? new Uint8Array(data16.length * 2) : image.data;
    if (depth > 8) {
      const view = new DataView(backing.buffer);
      data16.forEach((sample, i) => view.setUint16(i * 2, sample, true));
    }
    let readBytes = 0;
    const chunks: Uint8Array[] = [];
    for await (const chunk of encodeHeifFromStorage({ ...image, position: 0,
      ...(depth > 8 ? { storedData16: { position: 0, length: data16.length } } : {}) }, {
      allocate() { throw new Error("No extra pixel storage"); },
      async write() { throw new Error("No extra pixel copy"); },
      async read(position, length) {
        expect(length).toBeLessThanOrEqual(4096);
        readBytes += length;
        return backing.subarray(position, position + length);
      }
    }, new AbortController().signal, options)) chunks.push(chunk);
    expect(readBytes).toBe(backing.length);
    for (const bytes of [buffered, Buffer.concat(chunks)]) {
      expect(readHeifMetadata(bytes)).toMatchObject({ width, height: 2, channels: 1, hasAlpha: false, bitsPerSample: depth });
      const decoded = decodeHeifImage(bytes);
      expect(depth > 8 ? decoded.data16 : decoded.data).toEqual(depth > 8 ? data16 : image.data);
    }
  });
}

it("keeps grayscale alpha on the RGBA path", () => {
  const image: RgbaImage = { width: 2, height: 1, data: Uint8Array.of(137, 137, 137, 64, 200, 200, 200, 192),
    format: "pam", space: "b-w", channels: 2, hasAlpha: true, density: 72, depth: "uchar" };
  const bytes = encodeHeifImage(image, { format: "avif", lossless: true });
  expect(readHeifMetadata(bytes)).toMatchObject({ channels: 4, hasAlpha: true });
  expect(decodeHeifImage(bytes).data).toEqual(image.data);
});
