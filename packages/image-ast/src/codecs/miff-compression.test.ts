import { createHash } from "node:crypto";
import { expect, it, vi } from "vitest";
import { encodeMiffImage, encodeMiffFromStorage } from "./miff.js";
import type { RgbaImage } from "../ast.js";

// MIFF bytes independently decoded by ImageMagick 7.1.2-35 Q16-HDRI.
// These recorded images carry the sRGB white point, including Gray frames.
// Recorded here so unit tests need no native executable.
const nativeMiffHashes: Record<string, readonly string[]> = {
    "8/1/1": ["3ff41a7b3438e8627a61a1a637723fb817f6f39ba89a1e22f9e1b2c76ea529f6","b9ee72d2226c9b3342a164cef2b5294e98a861ec83b6eda2dd3aa953f05f448d"],
    "8/1/2": ["ddbe020128c902bc0353ea5de4e5928fa822608f92ba6083290ac562ea397759","70ad3ec10f8a552ffb88b372212e354e666a1ddd9ac0853a3c4ebec9de7bcea8"],
    "8/1/3": ["5b70bcdfa675d86d75447cf08cd05956fca698910ef8789e7edc215d81f608d9","05765cf282e02720804defb5ccb1a6e2aa8f34e90987a2f8e956fe71637c118b"],
    "8/1/4": ["40767d7c1a75bb2b08dfbe2c2b9ed0565ee14baa056236aba0f785ffa2e1a4dd","583be8b7d427f41f772f8698412b8f08d9fe60122564e757b04c58ef7e065070"],
    "8/2051/1": ["118fe1cac63f2b67db676c17163c6b603eed2f32d732b5a031edf18a869f8422","022499e17fb6884f52bd96ad86d8c91e578d2659d0c52d8d3ca1dcfbbc7239d3"],
    "8/2051/2": ["7dae6dc96b82b5d04e89d74ed35db646f3714f71c4b3614eaf46386c8fe9857b","3f10decd873623c8175aea54d879a1f591599cca25854fe6dc4965c2ece7d490"],
    "8/2051/3": ["2e48628e16b1386b675283eaec35967e0938b08eb561b9555b229e76a25c1eb4","965184ced717dc29c0ae3117d02941714e886c19e7c7cac7d1f2fdf6b65bec27"],
    "8/2051/4": ["6e6c937ec89992b52180f421d6495f897209d32905be5f908974308c42a0e593","a5b033b96f2f34ee58a96317891fb5b30be0e034ce24192dd841e2aea60c1595"],
    "16/1/1": ["906d006afc9a8295705de9b6902bf112d1283c81b6c540175d80cd0f06788141","5bff2b71a80d90f508315e43c16a5225432edf3ad38fa7eaed5eda7c7303d889"],
    "16/1/2": ["87095e2bfa005abca37ff4272483064fb0628876b4e4a7a7066866c2db46ca18","4c2915f4a35a395df26fda996dcabdf58ce474a1581618dc4551dfdf1cb4418b"],
    "16/1/3": ["28e5bc10b4c148992a95ada8d1c87ec5d9ac91a8d0f9be1045bda0cdff732da7","9767f501c54f3fffb0d1c608b0a88cdf8684d335302ddf0342e6505a6602b1cd"],
    "16/1/4": ["92ecbff62cbfc174cb04db27c7b454fb50a0612b637170c18a0706e5a88f6863","8f9255ff3b710b94943f965ba64474e6cfe9b9b73ee48224465eaebc3b4c3641"],
    "16/2051/1": ["37f83b127cc8ef17a1e3feb7ea0d68cb3fe35290a24d9032afb73ff2be88c08f","153c89ab1b1770f83d1c2f4a59da053dc55ffb3a599c52e03915a56513fa53b3"],
    "16/2051/2": ["6193b55ac69bc52a666f04cea136969528bf34a9ac90f4b92b161a3336e1eb09","85bf020e77f307fe9f67704e6b65b8f09c65b7d6b859089dc664fea0362116a8"],
    "16/2051/3": ["c8d29596d5a1a37cc5d6e05e2aef38ce7a395ac5365dce3719b3035b09035b62","74160bba901ff7b1dd76e3cd85c348b05786b20171bec6e9c4e5b81f3aadc847"],
    "16/2051/4": ["f7915699f24bf6bd8175e951e02b0d8f71cb51241e354b889a95d52dabd4cea7","fe4fd3e5e3a5a1045859f92d143888bc5d28b814a4195ba2274c84765c03796a"],
};

for (const depth of [8, 16] as const) for (const width of [1, 2051]) {
    it.each([1, 2, 3, 4] as const)(`compresses multiple frames with %i channels at ${depth} bits, width=${width}`, async channels => {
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
        for await (const chunk of encodeMiffFromStorage({ ...stored, storedMiffPages: { length: 2, async at() { return stored; } } }, storage, new AbortController().signal, depth, "zip")) chunks.push(chunk);
        expect(storage.read.mock.calls.every(([, size]) => size <= 8192)).toBe(true);
        const buffered = encodeMiffImage({ ...image, miffPages: [image, image] }, depth, "zip");

        expect([buffered, Buffer.concat(chunks)].map(bytes => createHash("sha256").update(bytes).digest("hex")))
            .toEqual(nativeMiffHashes[[depth, width, channels].join("/")]);
    });
}
