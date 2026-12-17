import { expect, it } from "vitest";
import type { RgbaImage } from "./ast.js";
import { encodeTiffImage, decodeTiffImage } from "./codecs/netpbm.js";
import { encodeTiffFromStorage } from "./codecs/tiff-storage.js";

for (const space of ["cmyk", "lab"] as const) {
  for (const depth of [8, 16] as const) {
    for (const hasAlpha of [false, true]) {
      for (const tiffCompression of ["none", "lzw", "deflate"] as const) {
        it.each([511, 512, 513, 1024, 1025])(
          `bounds ${space} ${depth}-bit alpha=${hasAlpha} ${tiffCompression} TIFF transfers at width=%i`,
          async width => {
            const image: RgbaImage & { magickColorspace?: "CIELab" } = {
              width, height: 1, format: "tiff", density: 144,
              space: space === "cmyk" ? "cmyk" : "srgb",
              ...(space === "lab" ? { magickColorspace: "CIELab" as const } : {}),
              channels: space === "cmyk" ? hasAlpha ? 5 : 4 : hasAlpha ? 4 : 3,
              hasAlpha, depth: depth === 16 ? "ushort" : "uchar",
              data: Uint8Array.from({ length: width * 4 }, (_, i) => i * 43 % 256),
              data16: Uint16Array.from({ length: width * 4 }, (_, i) => i * 11051 % 65536),
              hueSamples: Float64Array.from({ length: width * 4 }, (_, i) => (i * 37 % 256) / 255),
            };
            const options = { tiffCompression, tiffIntegerDepth: depth };
            async function encode(limit: number) {
              let allocated = width * 44;
              const memory = new Uint8Array(allocated + 131072);
              memory.set(image.data);
              memory.set(new Uint8Array(image.data16!.buffer), width * 4);
              memory.set(new Uint8Array(image.hueSamples!.buffer), width * 12);
              const storage = {
                allocate(length: number) { const position = allocated; allocated += length; return position; },
                async read(position: number, length: number) {
                  if (length > limit) throw new RangeError(`Storage read ${length} exceeds ${limit}`);
                  return memory.slice(position, position + length);
                },
                async write(position: number, bytes: Uint8Array) {
                  if (bytes.length > limit) throw new RangeError(`Storage write ${bytes.length} exceeds ${limit}`);
                  memory.set(bytes, position);
                },
              };
              const chunks: Uint8Array[] = [];
              for await (const chunk of encodeTiffFromStorage({
                ...image, position: 0, storedHueSamples: width * 12,
                storedData16: { position: width * 4, length: width * 8 },
              }, storage, new AbortController().signal, options)) chunks.push(chunk);
              return new Uint8Array(Buffer.concat(chunks));
            }
            const reference = await encode(Infinity);
            const bounded = await encode(16384);
            expect(bounded).toEqual(reference);
            expect(decodeTiffImage(bounded)).toEqual(decodeTiffImage(encodeTiffImage(image, options)));
          },
        );
      }
    }
  }
}
