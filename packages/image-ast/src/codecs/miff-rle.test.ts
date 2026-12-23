import { createHash } from "node:crypto";

import { expect, it, vi } from "vitest";
import { encodeImage } from "./index.js";
import { encodeStoredImage } from "../image-encode.js";
import type { RgbaImage } from "../ast.js";

// MIFF bytes independently decoded by ImageMagick 7.1.2-35 Q16-HDRI.
// These recorded images carry the sRGB white point, including Gray frames.
// Recorded here so unit tests need no native executable.
const nativeMiffHashes: Record<string, string> = {
    "8/1": "8116d8597a916c0e6e6eca4ac72eb67dcaec07821acb5b0e7793d0083031d7dd",
    "8/2": "0223d0e8224c8956f0ae7eb16a5d4a1875b822d90ecb13184d79fcd2797869ab",
    "8/3": "f488a8ddc950c0361b9dfea162678ea7eff2fdb257fcf13cf4b75306f17cded3",
    "8/4": "e6e5a8344fb280195a1939e5ac9562bf424704e468f9fabdb97ab0619fd1b070",
    "16/1": "8c4e480f8b7bf658de3f08bfbdf9afcfdf1b44c876334be7b53904f6133048a6",
    "16/2": "9076cc29b9727a7e95be69b9014b7fa619a69d9cdd0a133dc3e08143dad9eec3",
    "16/3": "edff6c21ef5072fe6b0c6ac728fce58046a1de2cd0b7b183c6b339eb31170106",
    "16/4": "fdb8fbfc50d9341d22d2d27247f086bad8a6eba7f59c40c714028d9fc86091fa",
};

for (const depth of [8, 16] as const) {
    it.each([1, 2, 3, 4] as const)(`encodes bounded RLE runs with %i channels at ${depth} bits`, async channels => {
        const width = 1027;
        const data = Uint8Array.from({ length: width * 4 }, (_, index) => [18, 52, 86, 128][index % 4]!);
        const data16 = Uint16Array.from(data, value => value * 257 + 1);
        const frame: RgbaImage = { width, height: 1, format: "png", depth: depth === 16 ? "ushort" : "uchar", density: 72,
            chromaticity: { "white-point": [0.3127, 0.329] }, space: channels <= 2 ? "b-w" : "srgb", channels, hasAlpha: channels === 2 || channels === 4, data, data16 };
        const encoded = encodeImage(frame, { format: "miff", miffDepth: depth, miffCompression: "rle" }).data;
        const source = depth === 16 ? new Uint8Array(data16.buffer) : data;
        const storage = { allocate: vi.fn(), write: vi.fn(), read: vi.fn(async (position: number, length: number) => source.subarray(position, position + length)) };
        const chunks: Uint8Array[] = [];
        for await (const chunk of encodeStoredImage({ ...frame, position: 0, storedData16: { position: 0, length: data16.length } }, storage, new AbortController().signal, { format: "miff", miffDepth: depth, miffCompression: "rle" })) chunks.push(chunk);
        expect(Buffer.concat(chunks)).toEqual(Buffer.from(encoded));
        const payload = encoded.subarray(encoded.indexOf(26) + 1);
        const stride = channels * depth / 8 + 1;
        expect(payload.length).toBe(5 * stride);
        expect([0, 1, 2, 3, 4].map(index => payload[(index + 1) * stride - 1])).toEqual([255, 255, 255, 255, 2]);
        const selected = channels <= 2 ? frame.hasAlpha ? [0, 3] : [0] : frame.hasAlpha ? [0, 1, 2, 3] : [0, 1, 2];
        expect([...payload.subarray(0, stride - 1)]).toEqual(selected.flatMap(index => depth === 8 ? [data[index]!] : [data16[index]! >> 8, data16[index]! & 255]));
        expect(storage.read.mock.calls.every(([, length]) => length <= 8192)).toBe(true);

        expect(createHash("sha256").update(encoded).digest("hex")).toBe(nativeMiffHashes[[depth, channels].join("/")]);
    });
}
