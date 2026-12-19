import { expect, it } from "vitest";
import { encodeTiffImage, readTiffHeader, decodeTiffImage } from "./netpbm.js";
import { encodeTiffFromStorage } from "./tiff-storage.js";
import { decodeMiffImage } from "./miff-input.js";
import { decodeMiffToStorage } from "./miff-input-storage.js";

it.each([8, 16])("retains %i-bit Lab working samples and alpha across MIFF storage chunks", async depth => {
    const width = 1025, samples = [0x1234, 0x5678, 0x9abc, 0x8001];
    const pixel = samples.flatMap(value => depth === 8 ? [value >>> 8] : [value >>> 8, value & 255]);
    const bytes = new Uint8Array([
        ...new TextEncoder().encode(`id=ImageMagick class=DirectClass colorspace=CIELab columns=${width} rows=1 depth=${depth} matte=True\n:\x1a`),
        ...Array.from({ length: width }, () => pixel).flat(),
    ]);
    const image = decodeMiffImage(bytes);
    const expected = Float64Array.from({ length: width * 4 }, (_, index) => depth === 8 ? (samples[index % 4]! >>> 8) / 255 : samples[index % 4]! / 65535);
    expect(image.hueSamples).toEqual(expected);
    expect(image.data).toEqual(Uint8Array.from(expected, value => Math.round(value * 255)));
    const memory = new Uint8Array(width * 44);
    let allocated = 0;
    const source = { size: bytes.length, async read(offset: number, length: number) { return bytes.slice(offset, offset + length); } };
    const storage = {
        allocate(length: number) { const position = allocated; allocated += length; return position; },
        async read(offset: number, length: number) { return memory.slice(offset, offset + length); },
        async write(offset: number, chunk: Uint8Array) { memory.set(chunk, offset); },
    };
    const stored = await decodeMiffToStorage(source, storage, new AbortController().signal);
    expect(stored.storedHueSamples).toBeDefined();
    expect(new Float64Array(memory.slice(stored.storedHueSamples!, stored.storedHueSamples! + width * 32).buffer)).toEqual(expected);
    expect(memory.slice(stored.position, stored.position + width * 4)).toEqual(image.data);
});

const pixels = [[11, 7, 201, 0], [54, 68, 238, 85], [97, 129, 19, 170], [140, 190, 56, 255], [183, 251, 93, 64], [226, 56, 130, 192]];
// Independent ImageMagick 7.1.2-35 Q16-HDRI Lab wrapping/export model.
const tiffPixels = {
    8: [[11, 135, 74, 0], [54, 196, 111, 85], [97, 2, 147, 170], [140, 63, 184, 255], [183, 124, 221, 64], [226, 184, 3, 192]],
    16: [[2827, 34567, 18890, 0], [13878, 50244, 28399, 21845], [24929, 386, 37651, 43690], [35980, 16063, 47160, 65535], [47031, 31740, 56669, 16448], [58082, 47160, 643, 49344]],
};

for (const alpha of [false, true]) it.each([
    { depth: 8, tiffEndian: "msb", tiffPlanar: false },
    { depth: 8, tiffEndian: "lsb", tiffPlanar: true },
    { depth: 16, tiffEndian: "lsb", tiffPlanar: false },
    { depth: 16, tiffEndian: "msb", tiffPlanar: true },
] as const)(`encodes direct MIFF Lab channels as TIFF in both storage paths, alpha=${alpha}: %j`, async ({ depth, ...encoding }) => {
    const bytes = new Uint8Array([
        ...new TextEncoder().encode(`id=ImageMagick class=DirectClass colorspace=CIELab columns=3 rows=2 depth=8 matte=${alpha}\n:\x1a`),
        ...pixels.flatMap(pixel => alpha ? pixel : pixel.slice(0, 3)),
    ]);
    const memory = new Uint8Array(65536);
    let allocated = 0;
    const source = { size: bytes.length, async read(offset: number, length: number) { return bytes.slice(offset, offset + length); } };
    const storage = {
        allocate(length: number) { const position = allocated; allocated += length; return position; },
        async read(offset: number, length: number) { return memory.slice(offset, offset + length); },
        async write(offset: number, chunk: Uint8Array) { memory.set(chunk, offset); },
    };
    const signal = new AbortController().signal;
    const options = { ...encoding, tiffIntegerDepth: depth, ...(encoding.tiffPlanar ? { tiffCompression: "deflate" as const } : {}) };
    const buffered = encodeTiffImage(decodeMiffImage(bytes), options);
    const stored = await decodeMiffToStorage(source, storage, signal);
    const chunks = [];
    for await (const chunk of encodeTiffFromStorage(stored, storage, signal, options)) chunks.push(chunk);
    expect(new Uint8Array(Buffer.concat(chunks))).toEqual(buffered);
    const header = readTiffHeader(buffered);
    expect(header).toMatchObject({ photometric: 8, bitsPerSample: depth, le: encoding.tiffEndian === "lsb", planar: encoding.tiffPlanar, compression: encoding.tiffPlanar ? 8 : 1, hasAlpha: alpha });
    if (!encoding.tiffPlanar) {
        const samples = tiffPixels[depth].flatMap(pixel => alpha ? pixel : pixel.slice(0, 3));
        const view = new DataView(buffered.buffer, buffered.byteOffset, buffered.byteLength);
        expect(samples.map((_, index) => depth === 8 ? view.getUint8(header.stripOffsets[0]! + index) : view.getUint16(header.stripOffsets[0]! + index * 2, header.le))).toEqual(samples);
    }
    const max = depth === 8 ? 255 : 65535;
    const expected = tiffPixels[depth].flatMap(([l, a, b, opacity]) => [l! / max,
        0.5 + (a! > max / 2 ? a! - max : a!) / max,
        0.5 + (b! > max / 2 ? b! - max : b!) / max,
        alpha ? opacity! / max : 1]);
    expect(Array.from(decodeTiffImage(buffered).hueSamples!)).toEqual(expected);
});
