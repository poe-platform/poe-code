import { createHash } from "node:crypto";

import { expect, it, vi } from "vitest";
import type { RgbaImage } from "../ast.js";
import { encodeMiffFromStorage, encodeMiffImage } from "./miff.js";

// MIFF bytes independently decoded by ImageMagick 7.1.2-35 Q16-HDRI.
// These recorded images carry the sRGB white point, including Gray frames.
// Recorded here so unit tests need no native executable.
const nativeMiffHashes: Record<string, readonly string[]> = {
    "8/1/none": ["a0a45732501006ca954a851226d54c49ab081f4c9d37927e906828f82b2fe05b","a0a45732501006ca954a851226d54c49ab081f4c9d37927e906828f82b2fe05b"],
    "8/1/rle": ["a0a45732501006ca954a851226d54c49ab081f4c9d37927e906828f82b2fe05b","a0a45732501006ca954a851226d54c49ab081f4c9d37927e906828f82b2fe05b"],
    "8/1/zip": ["7414e1dbcd55e84311bca782fae08246412f10ee752b1246ebbf307b60390e92","7414e1dbcd55e84311bca782fae08246412f10ee752b1246ebbf307b60390e92"],
    "8/1/bzip": ["a57bf2893fe22bb9b6b6f9780fc4030bd3c416784723ae704d2f22dc47d5c873","a57bf2893fe22bb9b6b6f9780fc4030bd3c416784723ae704d2f22dc47d5c873"],
    "8/2/none": ["6ced2c53825a63e2084871429014eac2871b92a178aed5f60da23bc5f4e5637e","6ced2c53825a63e2084871429014eac2871b92a178aed5f60da23bc5f4e5637e"],
    "8/2/rle": ["6ced2c53825a63e2084871429014eac2871b92a178aed5f60da23bc5f4e5637e","6ced2c53825a63e2084871429014eac2871b92a178aed5f60da23bc5f4e5637e"],
    "8/2/zip": ["f6f182e6aedc341e2757ae573a3f00562596d52664929aaa933de65edc01ec01","f6f182e6aedc341e2757ae573a3f00562596d52664929aaa933de65edc01ec01"],
    "8/2/bzip": ["ae1335243a94a4ddad737da337204fc0ff2dee61bcb09b4d8e048e7400fef7f7","ae1335243a94a4ddad737da337204fc0ff2dee61bcb09b4d8e048e7400fef7f7"],
    "8/3/none": ["34dd79cd21ce0a81e9128f1859b1840cd0da162fbde2916009da6b7018b0ce4e","34dd79cd21ce0a81e9128f1859b1840cd0da162fbde2916009da6b7018b0ce4e"],
    "8/3/rle": ["34dd79cd21ce0a81e9128f1859b1840cd0da162fbde2916009da6b7018b0ce4e","34dd79cd21ce0a81e9128f1859b1840cd0da162fbde2916009da6b7018b0ce4e"],
    "8/3/zip": ["262bd242fc3d1b700c22f62594755064238866cd0d820078fb4820cfdc0159cd","262bd242fc3d1b700c22f62594755064238866cd0d820078fb4820cfdc0159cd"],
    "8/3/bzip": ["7722da3a51bc3d5821118774a895820dfe75e2e5a1ca565cfaf1b0339d6f03f2","7722da3a51bc3d5821118774a895820dfe75e2e5a1ca565cfaf1b0339d6f03f2"],
    "8/4/none": ["f99b049efb8421cc5b951e09cc415fe6e5dcb47d309d1f27c0eddf69a37e7426","f99b049efb8421cc5b951e09cc415fe6e5dcb47d309d1f27c0eddf69a37e7426"],
    "8/4/rle": ["f99b049efb8421cc5b951e09cc415fe6e5dcb47d309d1f27c0eddf69a37e7426","f99b049efb8421cc5b951e09cc415fe6e5dcb47d309d1f27c0eddf69a37e7426"],
    "8/4/zip": ["66b72671adc8e8ad6cb42256adc1cae41f113c51f72978f65a888dfaab12f0ec","66b72671adc8e8ad6cb42256adc1cae41f113c51f72978f65a888dfaab12f0ec"],
    "8/4/bzip": ["82c48dacde9cb685cd78a7d4770670d2865b020447c29764b7f21ae8923c6684","82c48dacde9cb685cd78a7d4770670d2865b020447c29764b7f21ae8923c6684"],
    "16/1/none": ["beae35325d8faae91b05f9cd3337cab8099bc0f9f81285d2384a25416ad1f93a","beae35325d8faae91b05f9cd3337cab8099bc0f9f81285d2384a25416ad1f93a"],
    "16/1/rle": ["beae35325d8faae91b05f9cd3337cab8099bc0f9f81285d2384a25416ad1f93a","beae35325d8faae91b05f9cd3337cab8099bc0f9f81285d2384a25416ad1f93a"],
    "16/1/zip": ["c6251ce27cb25af2b45c6ffdea8decdad0efe34bd51573e292921a6ec48e1a35","5e6ffa9824f54f588a98921cf8b70f528217f5c5a85b24ae0e4db2761739833f"],
    "16/1/bzip": ["7897d6e3c031cac780876e2912df5d0b4237ecc7f6085e69481c2af48f5b992e","7897d6e3c031cac780876e2912df5d0b4237ecc7f6085e69481c2af48f5b992e"],
    "16/2/none": ["fea8882d405179164d48bf2d9cbd17c7e8b3906ca9201d58b24c0b9642eef25e","fea8882d405179164d48bf2d9cbd17c7e8b3906ca9201d58b24c0b9642eef25e"],
    "16/2/rle": ["fea8882d405179164d48bf2d9cbd17c7e8b3906ca9201d58b24c0b9642eef25e","fea8882d405179164d48bf2d9cbd17c7e8b3906ca9201d58b24c0b9642eef25e"],
    "16/2/zip": ["796ee667d7f061c74763b81f1e2c520b39509caf033bb314a10d72d0da5e0527","348180ec2674b6b3fc9f0331240a4a4a90a1b90811c4267907baa3d796b94129"],
    "16/2/bzip": ["c3d2864b53d930160d7b9df37c718b906c977cf2813adb4b7caac91bff17f2c9","c3d2864b53d930160d7b9df37c718b906c977cf2813adb4b7caac91bff17f2c9"],
    "16/3/none": ["687338ef0cc2cfc6abfb1537a7287a2f71ef546cf8724abdf359a06447d5148d","687338ef0cc2cfc6abfb1537a7287a2f71ef546cf8724abdf359a06447d5148d"],
    "16/3/rle": ["687338ef0cc2cfc6abfb1537a7287a2f71ef546cf8724abdf359a06447d5148d","687338ef0cc2cfc6abfb1537a7287a2f71ef546cf8724abdf359a06447d5148d"],
    "16/3/zip": ["d27e20fe9fcdfb54de89bfe0dd21533ea83a94d7d7bfc498650bdd984fdf9d4d","fe21e98f41921d753686ae38d59aebe905579885ded03d24b0d95cf146e78154"],
    "16/3/bzip": ["98d5318ea968f8105fa22235122290a78ea7d0f55b1d4f7c61725867a7aadeea","98d5318ea968f8105fa22235122290a78ea7d0f55b1d4f7c61725867a7aadeea"],
    "16/4/none": ["8bc02b6203534ef8a338d5cdf3ef2dc8fbfda3618d07508dc1b453c44faa709f","8bc02b6203534ef8a338d5cdf3ef2dc8fbfda3618d07508dc1b453c44faa709f"],
    "16/4/rle": ["8bc02b6203534ef8a338d5cdf3ef2dc8fbfda3618d07508dc1b453c44faa709f","8bc02b6203534ef8a338d5cdf3ef2dc8fbfda3618d07508dc1b453c44faa709f"],
    "16/4/zip": ["f29a93ece8796ec6866810ff7d5951388e97b79ca91aff8aadb35fd2defb7ad2","57fee1f94fabe6101bb28f50db3cc5a336705928310ea6849e8f33fa4b240e4f"],
    "16/4/bzip": ["642e5160cfe0a859dd6276c41de5994da97909021cfa7139a7dfa14fb0a37308","642e5160cfe0a859dd6276c41de5994da97909021cfa7139a7dfa14fb0a37308"],
};

for (const depth of [8, 16] as const) for (const channels of [1, 2, 3, 4] as const) {
    for (const compression of ["none", "rle", "zip", "bzip"] as const) {
        it(`preserves meta planes with ${channels} color/alpha channels, ${depth} bits, ${compression}`, async () => {
            const width = 1031, height = 2, size = width * height * 4;
            const data16 = Uint16Array.from({ length: size }, (_, index) => [0x1234, 0x5678, 0x9abc, 0x8001][index % 4]!);
            const image: RgbaImage = { width, height, data: Uint8Array.from(data16, value => Math.round(value / 257)), data16,
                format: "miff", chromaticity: { "white-point": [0.3127, 0.329] }, space: channels <= 2 ? "b-w" : "srgb", hasAlpha: channels === 2 || channels === 4, channels, depth: "ushort", density: 72 };
            const meta = [0, 1].map(channel => {
                // Identical color pixels with changing meta samples must not collapse into one RLE run.
                const samples = Uint16Array.from({ length: size }, (_, index) => (Math.floor(index / 4) * 1237 + channel * 97) % 65536);
                return { ...image, data: Uint8Array.from(samples, value => Math.round(value / 257)), data16: samples };
            });
            const source = Buffer.concat([image, ...meta].map(plane => depth === 16 ? new Uint8Array(plane.data16!.buffer) : plane.data));
            const retained = [image, ...meta].map((plane, index) => ({ ...plane, position: index * size, ...(depth === 16 ? { storedData16: { position: index * size * 2, length: size } } : {}) }));
            const borrowed = Buffer.alloc(8192);
            const storage = { allocate: vi.fn(), write: vi.fn(), read: vi.fn(async (position: number, length: number) => {
                borrowed.fill(0);
                borrowed.set(source.subarray(position, position + length));
                return borrowed.subarray(0, length);
            }) };
            const chunks: Uint8Array[] = [];
            for await (const chunk of encodeMiffFromStorage({ ...retained[0]!, storedMetaChannels: retained.slice(1) }, storage, new AbortController().signal, depth, compression)) chunks.push(chunk);
            expect(storage.read.mock.calls.every(([, length]) => length <= 8192)).toBe(true);
            const buffered = encodeMiffImage({ ...image, metaChannels: meta }, depth, compression);
            const selected = channels <= 2 ? image.hasAlpha ? [0, 3] : [0] : image.hasAlpha ? [0, 1, 2, 3] : [0, 1, 2];
            const expected = Array.from({ length: width * height }, (_, pixel) => [
                ...selected.map(channel => ({ plane: image, index: pixel * 4 + channel })),
                ...meta.map(plane => ({ plane, index: pixel * 4 })),
            ].flatMap(({ plane, index }) => depth === 8 ? [plane.data[index]!] : [plane.data16![index]! >>> 8, plane.data16![index]! & 255])).flat();
            for (const bytes of [buffered, Buffer.concat(chunks)]) {
                const end = bytes.indexOf(26);
                expect(new TextDecoder().decode(bytes.subarray(0, end))).toContain(`number-channels=${channels + 2} number-meta-channels=2`);
                if (compression === "none" || compression === "rle") expect([...bytes.subarray(end + 1)]).toEqual(expected);

            }

            expect([buffered, Buffer.concat(chunks)].map(bytes => createHash("sha256").update(bytes).digest("hex")))
                .toEqual(nativeMiffHashes[[depth, channels, compression].join("/")]);
        });
    }
}
