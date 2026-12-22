import { expect, test } from "vitest";
import { decodeSvgImage, readSvgMetadata } from "./svg-pdf.js";
import { readSvgMetadataFromSource } from "./svg-metadata-source.js";
import { decodeSvgSourceToStorage, decodeSvgToStorage } from "./svg-storage.js";
import type { ImageByteStorage } from "./png-storage.js";

for (const [width, height, pixels] of [
  ["6pt", "3pt", [8, 4]],
  ["0.5pc", "0.25pc", [8, 4]],
  ["0.25in", "0.125in", [24, 12]],
  ["0.635cm", "0.3175cm", [24, 12]],
  ["6.35mm", "3.175mm", [24, 12]],
  ["6px", "3px", [6, 3]],
  ["6", "3", [6, 3]]
] as const) {
  for (const density of [undefined, 72, 144]) {
    for (const artwork of [false, true]) {
      test(`${width} × ${height}, density ${density ?? "default"}, ${artwork ? "gradient" : "flat"}`, async () => {
        const defs = artwork ? '<defs><linearGradient id="p"><stop stop-color="red"/><stop offset="1" stop-color="red"/></linearGradient></defs>' : "";
        const bytes = new TextEncoder().encode(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 6 3">${defs}<rect width="6" height="3" fill="${artwork ? "url(#p)" : "red"}"/></svg>`);
        const source = { size: bytes.length, async read(position: number, length: number) { return bytes.subarray(position, position + length); } };
        const options = density === undefined ? {} : { density };
        const scale = (density ?? 72) / 72;
        const expected = { width: pixels[0] * scale, height: pixels[1] * scale };
        const data = new Uint8Array(expected.width * expected.height * 4);
        for (let at = 0; at < data.length; at += 4) data.set([255, 0, 0, 255], at);
        const signal = new AbortController().signal;
        expect(readSvgMetadata(bytes, options)).toMatchObject(expected);
        expect(await readSvgMetadataFromSource(source, signal, options)).toMatchObject(expected);
        expect(decodeSvgImage(bytes, options)).toMatchObject({ ...expected, data });
        for (const retainedSource of [false, true]) {
          let surface = new Uint8Array(0);
          const storage: ImageByteStorage = {
            allocate(length) { surface = new Uint8Array(length); return 0; },
            async read(position, length) { return surface.slice(position, position + length); },
            async write(position, chunk) { surface.set(chunk, position); }
          };
          const image = retainedSource
            ? await decodeSvgSourceToStorage(source, storage, signal, options)
            : await decodeSvgToStorage(bytes, storage, signal, options);
          expect(image).toMatchObject(expected);
          expect(surface).toEqual(data);
        }
      });
    }
  }
}

test("checks converted physical dimensions before allocating retained artwork", async () => {
  const bytes = new TextEncoder().encode('<svg width="6pt" height="3pt"><defs/></svg>');
  const storage: ImageByteStorage = {
    allocate() { throw new Error("unexpected allocation"); },
    async read() { throw new Error("unexpected read"); },
    async write() { throw new Error("unexpected write"); }
  };
  const signal = new AbortController().signal;
  const options = { limitInputPixels: 24 };
  await expect(decodeSvgToStorage(bytes, storage, signal, options)).rejects.toThrow("pixel limit");
  await expect(decodeSvgSourceToStorage({ size: bytes.length, async read(position, length) { return bytes.subarray(position, position + length); } }, storage, signal, options)).rejects.toThrow("pixel limit");
});
