import { expect, it } from "vitest";
import type { RgbaImage } from "./ast.js";
import { decodeImage, encodeImage } from "./codecs/index.js";
import { encodeBmpFromStorage } from "./codecs/bmp-storage.js";
import type { ImageByteStorage } from "./codecs/png-storage.js";

// ImageMagick 7.1.2-35 Q16-HDRI: 3x2 PAM, -type Palette, dib:out.raw.
// Recorded native decoded RGBA8 pixels; palette quantization precedes this encoder.
const fixtures = [
    { name: "rgb16", rgba: "124081fffe0000ff00fe00ff0000feff124081fffefefeff", space: "srgb" },
    { name: "rgba8", rgba: "000000ff000000ff00ff00ff0000ffff124081ffffffffff", space: "srgb" },
    { name: "gray8", rgba: "000000ff121212ff404040ff818181ffc9c9c9ffffffffff", space: "b-w" }
] as const;

for (const mode of ["buffered", "streamed"] as const) {
    for (const bmpCompression of [undefined, "none", "rle"] as const) {
        it.each(fixtures)(`writes native indexed DIB layout and pixels ($name, ${mode}, ${bmpCompression ?? "default"})`, async ({ rgba, space }) => {
            const image: RgbaImage = {
                width: 3, height: 2, data: Buffer.from(rgba, "hex"), format: "pam",
                space, channels: 3, depth: "uchar", density: 72, hasAlpha: false, isPalette: true
            };
            const options = { format: "bmp", bmpFormat: "dib", bmpCompression } as const;
            let bytes: Uint8Array;
            if (mode === "buffered") bytes = encodeImage(image, options).data;
            else {
                const storage: ImageByteStorage = {
                    allocate() { throw new Error("Encoding must not allocate storage"); },
                    async read(position, length) { return image.data.slice(position, position + length); },
                    async write() { throw new Error("Encoding must not mutate source pixels"); }
                };
                const chunks: Uint8Array[] = [];
                for await (const chunk of encodeBmpFromStorage({ ...image, position: 0 }, storage, new AbortController().signal, options)) chunks.push(chunk);
                bytes = Buffer.concat(chunks);
            }
            const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
            expect(view.getUint32(0, true)).toBe(40);
            expect(view.getUint16(14, true)).toBe(8);
            expect(view.getUint32(16, true)).toBe(bmpCompression === "none" ? 0 : 1);
            expect(view.getUint32(32, true)).toBe(256);
            expect(view.getUint32(20, true)).toBe(bytes.length - 40 - 256 * 4);
            if (bmpCompression === "none") expect(bytes.length).toBe(1072);
            expect(Buffer.from(decodeImage(bytes).data).toString("hex")).toBe(rgba);
        });
    }
}

for (const bmpFormat of ["dib", "bmp2", "bmp3", "bmp4"] as const) {
    it.each([
        { name: "monochrome", rgb: [0, 0xffffff], bits: 1 },
        { name: "two colors", rgb: [0xff0000, 0x00ff00], bits: 1 },
        { name: "six colors", rgb: [0, 0x121212, 0x404040, 0x818181, 0xc9c9c9, 0xffffff], bits: 4 }
    ])(`preserves ${bmpFormat} palette choices ($name)`, ({ name, rgb, bits }) => {
        const image: RgbaImage = {
            width: rgb.length, height: 1,
            data: Uint8Array.from(rgb.flatMap(color => [color >>> 16, color >>> 8 & 255, color & 255, 255])),
            format: "pam", space: "srgb", channels: 3, depth: "uchar", density: 72, hasAlpha: false, isPalette: true
        };
        const bytes = encodeImage(image, { format: "bmp", bmpFormat }).data;
        const headerOffset = bmpFormat === "dib" ? 0 : 14;
        const view = new DataView(bytes.buffer, bytes.byteOffset + headerOffset, bytes.byteLength - headerOffset);
        const indexedDib = bmpFormat === "dib" && name !== "monochrome";
        expect(view.getUint16(bmpFormat === "bmp2" ? 10 : 14, true)).toBe(indexedDib ? 8 : bits);
        if (bmpFormat !== "bmp2") expect(view.getUint32(16, true)).toBe(indexedDib ? 1 : 0);
        expect(decodeImage(bytes).data).toEqual(image.data);
    });
}
