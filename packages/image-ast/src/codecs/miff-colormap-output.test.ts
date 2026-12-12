import { createHash } from "node:crypto";

import { expect, it, vi } from "vitest";
import type { RgbaImage } from "../ast.js";
import { encodeMiffFromStorage, encodeMiffImage } from "./miff.js";
import { decodeMiffImage, readMiffHeader } from "./miff-input.js";
import { decodeMiffToStorage } from "./miff-input-storage.js";

// MIFF bytes independently decoded by ImageMagick 7.1.2-35 Q16-HDRI.
// Recorded here so unit tests need no native executable.
const nativeMiffHashes: Record<string, string> = {
    "8/false/none": "51ecd6fc3118e97c19267ca3808d9a34f147b6216d30fb350021c354fb991b92",
    "8/false/rle": "d216ee0c1510746ab88655e05e41df53d33ddbb45bfa3b65c9ce5c55a01a4b06",
    "8/false/zip": "9809ff9d6c897a5f3f5175036ec487728c5b0f40cae299af889bb56cf888c0b2",
    "8/false/bzip": "9d9455a6c23032ad54d01aa3b07ecc1f9b135a8cf1e1a316064a28ee58fdfc86",
    "8/true/none": "5d98b55776d3c6613099c96a14e86828e858953dc827853501a709b7372f5e1f",
    "8/true/rle": "6764547d1fa7f58d903a48a222f33b91e325dc8b159d424711a2b7799094af54",
    "8/true/zip": "0f82b107fa8b3f1dd9cc9fd91e8f1ad4a5036a1e7e6116169d09e1fccadea3c3",
    "8/true/bzip": "d5cbacd8ba6fd17c189ba8cefe78b06176f27b64a291ced48a620b80e06f547d",
    "16/false/none": "94605b09d78e727800a89f045a8432c910a25a6fb6fdd754067117af1dcc5d1c",
    "16/false/rle": "a8423e447cdb34d99a51b8aa29eb486e0b40f4856356ca2ae9799f9315639b9a",
    "16/false/zip": "222684d0f64c225142713b99d2f91f641ac2825fbb94afa00589816943958671",
    "16/false/bzip": "ca12da1c8893596323e3daa2d42debcbaba37ae4fb9fc52bcf2153d7441c6a7c",
    "16/true/none": "b5735bbb16776d42ed134de024833019c2a312a18a6e90129f2418ffbce71c35",
    "16/true/rle": "320474f828938e65b2e8f9e6cff8225a9ec6630e293c031e392f85b16622f2b5",
    "16/true/zip": "10fd59dc41736b3c8596ded72b844ab1faea8402df15e2bcbdbdfb5c104651b0",
    "16/true/bzip": "b391afe127b92ab8cdb2023373ae8ffec829ab8e5b4b2de7135d925cc5ac3482",
};

for (const depth of [8, 16] as const) for (const hasAlpha of [false, true]) {
    it.each(["none", "rle", "zip", "bzip"] as const)(`keeps indexed pixels across storage chunks (${depth} bits, alpha=${hasAlpha}, %s)`, async compression => {
        const width = 1031, palette = Uint8Array.of(255, 0, 0, 0, 255, 0, 255, 0, 0, 0, 0, 255);
        const indices = Uint8Array.from({ length: width }, (_, i) => i < 1025 ? 2 : 1);
        const data = Uint8Array.from({ length: width * 4 }, (_, i) => i % 4 === 3 ? 128 : palette[indices[Math.floor(i / 4)]! * 3 + i % 4]!);
        const data16 = Uint16Array.from(data, (value, i) => i % 4 === 3 ? 0x8001 : value * 257);
        const image: RgbaImage = { width, height: 1, data, data16, pngPalette: { bytes: palette, depth: 2 }, pngIndices: indices,
            format: "png", space: "srgb", hasAlpha, channels: hasAlpha ? 4 : 3, depth: "ushort", density: 72 };
        const backing = Buffer.concat([data, new Uint8Array(data16.buffer), indices]), borrowed = new Uint8Array(8192);
        const storage = { allocate: vi.fn(), write: vi.fn(), read: vi.fn(async (position: number, length: number) => {
            expect(length).toBeLessThanOrEqual(borrowed.length);
            borrowed.fill(0); borrowed.set(backing.subarray(position, position + length));
            return borrowed.subarray(0, length);
        }) };
        const stored = { ...image, position: 0, storedData16: { position: data.length, length: data.length }, storedPngIndices: { position: data.length * 3, width, height: 1 } };
        const chunks: Uint8Array[] = [];
        for await (const chunk of encodeMiffFromStorage({ ...stored, storedMiffPages: { length: 2, async at() { return stored; } } }, storage, new AbortController().signal, depth, compression)) chunks.push(chunk);
        for (const bytes of [encodeMiffImage({ ...image, miffPages: [image, image] }, depth, compression), Buffer.concat(chunks)]) {
            const output = Buffer.from(bytes), offset = output.indexOf(Buffer.from([58, 26])) + 2;
            expect(output.subarray(0, offset).toString()).toContain("class=PseudoClass colors=4");
            expect(output.subarray(offset, offset + palette.length * depth / 8)).toEqual(Buffer.from(depth === 8 ? palette : [...palette].flatMap(value => [value, value])));
            expect(readMiffHeader(bytes).metadata.pages).toBe(2);
            const decoded = decodeMiffImage(bytes, { page: 1 });
            expect(decoded.data.filter((_, i) => i % 4 !== 3)).toEqual(data.filter((_, i) => i % 4 !== 3));
            expect([...decoded.data].filter((_, i) => i % 4 === 3).every(value => value === (hasAlpha ? 128 : 255))).toBe(true);
            const retained = new Uint8Array(width * 12);
            let end = 0;
            const reread = await decodeMiffToStorage({ size: bytes.length, async read(offset, length) { return bytes.subarray(offset, offset + length); } }, {
                allocate(length) { const offset = end; end += length; return offset; },
                async read(offset, length) { return retained.subarray(offset, offset + length); },
                async write(offset, data) { retained.set(data, offset); }
            }, new AbortController().signal, { page: 1 });
            expect(retained.subarray(reread.position, reread.position + data.length)).toEqual(decoded.data);
            if (depth === 16) expect(new Uint16Array(retained.buffer, reread.storedData16!.position, data.length)).toEqual(decoded.data16);

            expect(createHash("sha256").update(bytes).digest("hex")).toBe(nativeMiffHashes[[depth, hasAlpha, compression].join("/")]);
        }
    });
}

for (const depth of [8, 16] as const) {
    it.each([false, true])(`keeps direct output for changed pixels or an explicit direct class (${depth} bits, direct=%s)`, async direct => {
        const data = Uint8Array.of(255, 0, 0, 255), data16 = Uint16Array.of(65534, 0, 0, 65535);
        if (direct) data16[0] = 65535;
        else if (depth === 8) data[0] = 254;
        const image: RgbaImage = { width: 1, height: 1, data, data16, ...(direct ? { isPalette: false } : {}), pngPalette: { bytes: Uint8Array.of(255, 0, 0), depth: 1 }, pngIndices: Uint8Array.of(0),
            format: "png", space: "srgb", hasAlpha: false, channels: 3, depth: "ushort", density: 72 };
        const backing = Buffer.concat([data, new Uint8Array(data16.buffer), image.pngIndices!]);
        const storage = { allocate: vi.fn(), write: vi.fn(), async read(offset: number, length: number) { return backing.subarray(offset, offset + length); } };
        const chunks: Uint8Array[] = [];
        for await (const chunk of encodeMiffFromStorage({ ...image, position: 0, storedData16: { position: 4, length: 4 }, storedPngIndices: { position: 12, width: 1, height: 1 } }, storage, new AbortController().signal, depth)) chunks.push(chunk);
        for (const bytes of [encodeMiffImage(image, depth), Buffer.concat(chunks)]) {
            expect(Buffer.from(bytes).toString()).toContain("class=DirectClass colors=0");
            const decoded = decodeMiffImage(bytes);
            expect(depth === 8 ? decoded.data : decoded.data16).toEqual(depth === 8 ? data : data16);
        }
    });
}
