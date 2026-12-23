import { createHash } from "node:crypto";
import { expect, it, vi } from "vitest";
import { encodeMiffImage, encodeMiffFromStorage } from "./miff.js";
import type { RgbaImage } from "../ast.js";

// MIFF bytes independently decoded by ImageMagick 7.1.2-35 Q16-HDRI.
// These recorded images carry the sRGB white point, including Gray frames.
// Recorded here so unit tests need no native executable.
const nativeMiffHashes: Record<string, string> = {
    "8/1/1": "c78c9c62e4c577f5730c8af1519638bb7e634cc53ce625b3934b9b5e014b3bfc",
    "8/1/2": "5622d14e6e3fb1a870d7fcc960981f65cd1e3b8f8b2d6213302d3cc0d87b5195",
    "8/1/3": "312f6ed74e77822c72b6bf3eedaceaf164776a76359fff378f5de4a753ab83e8",
    "8/1/4": "3e83563b97994ae9e31318230154b8c72527ab0036443f95603d28e3a1e4f095",
    "8/2051/1": "d11077c0f7d94879eb8d81534f6c5bc3620432c7a84d1fa37424b75ae52b1817",
    "8/2051/2": "09c2437538d44f3f010845514679495269bd0f3d45011f29ed91e123cbc63db9",
    "8/2051/3": "b8a8bfb78f8f235c6320ee53c609fafb6002b3d269a6f47ba340249271066edc",
    "8/2051/4": "fe1596ca8ac5bc71328e88da7648911d8fd276d0badfd428bec11146ad093838",
    "16/1/1": "8b404820f15b7655263dd43ba8df5698ab63153fd38b69f91530decca5bc9139",
    "16/1/2": "c3f7b24355ae931b904dc7f9989d186b9e0fc2f69c125cdbec5b37b67353812d",
    "16/1/3": "515559a8e6c09228ee11835f5c7586b1548b2b726435ba6ae868925467eece53",
    "16/1/4": "f2049014bf22c46d8f8fd4a60aa544d3cd748fd830e1d695cdf30bd1b0db843f",
    "16/2051/1": "b68fb48dc7fb7a6a11b17d65ed8fc504f015bb43ef3f729ecfad1c5ad180ba34",
    "16/2051/2": "03fa228c9ea1095156a9c065a14e7734d9f19fac3e33e71643d02ee36d11e3f8",
    "16/2051/3": "bf57265deefb86d69a20fee35478511c4656df627ce48fa9f535ecb92f9ac0ca",
    "16/2051/4": "3ca6f8d3a8dbca0b9d24969f657470ad90e983cd46cd51a13da65569f198331d",
};

for (const depth of [8, 16] as const) for (const width of [1, 2051]) {
    it.each([1, 2, 3, 4] as const)(`BZip compresses multiple frames with %i channels at ${depth} bits, width=${width}`, async channels => {
        let seed = 1;
        const data = Uint8Array.from({ length: 4 * 2051 }, () => {
            seed = (Math.imul(seed, 1664525) + 1013904223) | 0;
            return seed >>> 24;
        });
        const data16 = Uint16Array.from({ length: data.length }, (_, index) => (index * 1237) & 65535);
        const image: RgbaImage = { width, height: 2051 / width, data, ...(depth === 16 ? { data16 } : {}), format: "miff", chromaticity: { "white-point": [0.3127, 0.329] }, space: channels <= 2 ? "b-w" : "srgb", channels, depth: depth === 16 ? "ushort" : "uchar", density: 72, hasAlpha: channels === 2 || channels === 4 };
        const source = depth === 16 ? new Uint8Array(data16.buffer) : data;
        const stored = { ...image, position: 0, ...(depth === 16 ? { storedData16: { position: 0, length: data.length } } : {}) };
        const storage = { allocate: vi.fn(), write: vi.fn(), read: vi.fn(async (position: number, size: number) => source.subarray(position, position + size)) };
        const chunks: Uint8Array[] = [];
        for await (const chunk of encodeMiffFromStorage({ ...stored, storedMiffPages: { length: 2, async at() { return stored; } } }, storage, new AbortController().signal, depth, "bzip")) chunks.push(chunk);
        expect(storage.read.mock.calls.every(([, size]) => size <= 8192)).toBe(true);
        const buffered = encodeMiffImage({ ...image, miffPages: [image, image] }, depth, "bzip");
        expect(Buffer.concat(chunks)).toEqual(Buffer.from(buffered));

        expect(createHash("sha256").update(buffered).digest("hex")).toBe(nativeMiffHashes[[depth, width, channels].join("/")]);
    });
}
