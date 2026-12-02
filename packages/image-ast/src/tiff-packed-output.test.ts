import { expect, it } from "vitest";
import { decodeImage, encodeImage } from "./codecs/index.js";
import { encodeTiffFromStorage } from "./codecs/tiff-storage.js";
import type { OutputEncodeOptions, RgbaImage } from "./ast.js";

for (const hasAlpha of [false, true]) for (const bits of [1, 2, 4] as const) {
    for (const compression of ["none", "lzw", "deflate", "packbits"] as const) {
        for (const layout of [{}, {tiffRowsPerStrip: 2, tiffEndian: "msb"}, {tiffRowsPerStrip: 2, tiffPlanar: true}, {tiffTile: {width: 32, height: 16}, tiffBig: true, tiffFillOrder: "lsb"}] satisfies OutputEncodeOptions[]) {
            it(`packs ${hasAlpha ? "gray-alpha" : "gray"} ${bits}-bit ${compression} rows across chunks (${JSON.stringify(layout)})`, async () => {
                const width = 1025, height = 3, maximum = 2 ** bits - 1;
                const data = Uint8Array.from({length: width * height * 4}, (_, i) => i % 4 === 3 ? (hasAlpha ? (maximum - Math.floor(i / 4) % (maximum + 1)) * 255 / maximum : 255) : (Math.floor(i / 4) % (maximum + 1)) * 255 / maximum);
                const image: RgbaImage = {width, height, data, space: "b-w", hasAlpha, bitsPerSample: bits};
                const options = {...layout, format: "tiff" as const, tiffCompression: compression};
                const buffered = encodeImage(image, options).data;
                const memory = new Uint8Array(2 ** 20);
                memory.set(data);
                let end = data.length;
                const storage = {
                    allocate(length: number) { const at = end; end += length; return at; },
                    async read(at: number, length: number) { return memory.slice(at, at + length); },
                    async write(at: number, bytes: Uint8Array) { memory.set(bytes, at); }
                };
                const parts: Uint8Array[] = [];
                for await (const part of encodeTiffFromStorage({...image, position: 0}, storage, new AbortController().signal, options)) parts.push(part);
                expect(new Uint8Array(Buffer.concat(parts))).toEqual(buffered);
                expect(decodeImage(buffered)).toMatchObject({bitsPerSample: bits, hasAlpha, data});
                expect(memory.subarray(0, data.length)).toEqual(data);
            });
        }
    }
}
