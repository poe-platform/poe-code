import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { readFileSync } from "node:fs";
import { onTestFinished, expect, it } from "vitest";

import sharp from "./index.js";
import { decodeTiffImage } from "./codecs/netpbm.js";

// libtiff regression, ghostpdl aa5e4d93b223eb4193e3d846a53cf0182aa8752e:
// tiff/test/images/test_float64_predictor2_be_lzw.tif
// SHA256 92b52def55d4fad284fe74b447b1a4a008c4ae0c2eeb80044e18b8f5a192f670.
// Little-endian counterpart made with tiffcp -L -c lzw:2.
it.each(["be", "le"])("decodes the libtiff float64 LZW regression (%s)", async endian => {
    const bytes = readFileSync(new URL(`./fixtures/tiff/float64-predictor2-${endian}.tif`, import.meta.url));
    expect(decodeTiffImage(bytes).data).toEqual(new Uint8Array(20 * 20 * 4).fill(255));
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    await writeFuseFile(filesystem, "/in.tif", bytes);
    expect(await sharp("/in.tif", { filesystem: filesystem }).raw().toBuffer()).toEqual(new Uint8Array(20 * 20).fill(255));
});

function fixture(le: boolean, tiled: boolean, planar: boolean, bits = 64, predictor = 2) {
    const width = 3, height = 2, channels = 3, sampleBytes = 8;
    // Decreasing IEEE bit patterns force modulo-2^64 wraparound; each row/channel differs.
    const values = [1, 0.5, 0.25, 0.125, 0.75, 0, 0.875, 0.25, 1, 0.25, 1, 0.5, 0.75, 0, 0.125, 1, 0.5, 0.875];
    const chunks: Uint8Array[] = [];
    for (let plane = 0; plane < (planar ? channels : 1); plane++) {
        const stride = width * (planar ? 1 : channels), raw = new Uint8Array(stride * height * sampleBytes), view = new DataView(raw.buffer);
        for (let i = 0; i < stride * height; i++) view.setFloat64(i * 8, values[planar ? i * channels + plane : i]!, le);
        for (let row = 0; row < height; row++) for (let x = stride - 1; x >= (planar ? 1 : channels); x--) {
            const at = (row * stride + x) * 8, previous = at - (planar ? 1 : channels) * 8;
            view.setBigUint64(at, BigInt.asUintN(64, view.getBigUint64(at, le) - view.getBigUint64(previous, le)), le);
        }
        chunks.push(raw);
    }
    const offsets = chunks.map((_, i) => 8 + i * chunks[0]!.length);
    const tags: [number, number, number[]][] = [[256, 4, [width]], [257, 4, [height]], [258, 3, [bits, bits, bits]], [259, 3, [1]], [262, 3, [2]], [277, 3, [channels]], [284, 3, [planar ? 2 : 1]], [317, 3, [predictor]], [339, 3, [3, 3, 3]]];
    tags.push(...(tiled ? [[322, 4, [width]], [323, 4, [height]], [324, 4, offsets], [325, 4, chunks.map(chunk => chunk.length)]] : [[273, 4, offsets], [278, 4, [height]], [279, 4, chunks.map(chunk => chunk.length)]]) as typeof tags);
    const ifd = 8 + chunks.reduce((sum, chunk) => sum + chunk.length, 0);
    let extra = ifd + 2 + tags.length * 12 + 4;
    const bytes = new Uint8Array(extra + 128), view = new DataView(bytes.buffer);
    bytes.set(le ? [73, 73, 42, 0] : [77, 77, 0, 42]);
    view.setUint32(4, ifd, le);
    chunks.forEach((chunk, i) => bytes.set(chunk, offsets[i]!));
    view.setUint16(ifd, tags.length, le);
    tags.forEach(([tag, type, values], i) => {
        const at = ifd + 2 + i * 12, size = type === 3 ? 2 : 4;
        view.setUint16(at, tag, le); view.setUint16(at + 2, type, le); view.setUint32(at + 4, values.length, le);
        const start = values.length * size <= 4 ? at + 8 : extra;
        if (start === extra) { view.setUint32(at + 8, extra, le); extra += values.length * size; }
        values.forEach((value, j) => { if (size === 2) view.setUint16(start + j * size, value, le); else view.setUint32(start + j * size, value, le); });
    });
    return { bytes, expected: Uint8Array.from(values, value => Math.round(value * 255)) };
}

for (const le of [false, true]) for (const tiled of [false, true]) for (const planar of [false, true]) {
    it(`reverses float64 differences with row resets and channel stride (${JSON.stringify({ le, tiled, planar })})`, async () => {
        const { bytes, expected } = fixture(le, tiled, planar);
        const image = decodeTiffImage(bytes);
        expect(image.data.filter((_, i) => i % 4 !== 3)).toEqual(expected);
        const filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        await writeFuseFile(filesystem, "/in.tif", bytes);
        expect(await sharp("/in.tif", { filesystem: filesystem }).raw().toBuffer()).toEqual(expected);
    });
}

it.each([[12, 2], [24, 2], [64, 3], [64, 9]])("rejects unsupported %i-bit predictor %i", async (bits, predictor) => {
    const { bytes } = fixture(true, false, false, bits, predictor);
    expect(() => decodeTiffImage(bytes)).toThrow("Unsupported TIFF predictor");
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    await writeFuseFile(filesystem, "/in.tif", bytes);
    await expect(sharp("/in.tif", { filesystem: filesystem }).raw().toBuffer()).rejects.toThrow("Unsupported TIFF predictor");
});
