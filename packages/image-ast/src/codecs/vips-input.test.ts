import { expect, it, vi } from "vitest";
import { decodeImage, readImageMetadata } from "./index.js";
import { readImageMetadataFromSource } from "./metadata-source.js";
import { storedImageDecoder } from "./stored-decoder.js";

function fixture(channels: number, values: number[], littleEndian = false, width = 2, height = 1, sixteen = false) {
    const bytes = new Uint8Array(64 + values.length * (sixteen ? 2 : 1)), view = new DataView(bytes.buffer);
    view.setUint32(0, 0x08f2a6b6, littleEndian);
    view.setUint32(4, width, littleEndian); view.setUint32(8, height, littleEndian);
    view.setUint32(12, channels, littleEndian); view.setUint32(20, sixteen ? 2 : 0, littleEndian);
    view.setUint32(28, channels < 3 ? sixteen ? 26 : 1 : 22, littleEndian);
    view.setFloat32(32, 1, littleEndian); view.setFloat32(36, 2, littleEndian);
    values.forEach((value, i) => { if (sixteen) view.setUint16(64 + i * 2, value, littleEndian); else bytes[64 + i] = value; });
    return bytes;
}
function source(bytes: Uint8Array) {
    return { size: bytes.length, read: vi.fn(async (position: number, length: number) => bytes.subarray(position, position + length)) };
}
function storage() {
    const memory = new Uint8Array(100_000); let end = 0;
    return {
        allocate: vi.fn((length: number) => { const position = end; end += length; return position; }),
        write: vi.fn(async (position: number, bytes: Uint8Array) => { memory.set(bytes, position); }),
        read: vi.fn(async (position: number, length: number) => memory.slice(position, position + length))
    };
}
const signal = new AbortController().signal;

it.each([
    [1, [64, 192], [64, 64, 64, 255, 192, 192, 192, 255]],
    [2, [64, 128, 192, 255], [64, 64, 64, 128, 192, 192, 192, 255]],
    [3, [1, 9, 3, 14, 50, 74], [1, 9, 3, 255, 14, 50, 74, 255]],
    [4, [1, 9, 3, 1, 14, 50, 74, 18], [1, 9, 3, 1, 14, 50, 74, 18]]
] as const)("decodes %i VIPS bands through buffered and retained paths", async (channels, values, expected) => {
    for (const littleEndian of [false, true]) for (const sixteen of [false, true]) {
        const bytes = fixture(channels, values.map(value => value * (sixteen ? 257 : 1)), littleEndian, 2, 1, sixteen);
        const metadata = readImageMetadata(bytes), input = source(bytes), backing = storage();
        expect(metadata).toMatchObject({ format: "vips", width: 2, height: 1, channels, bitsPerSample: sixteen ? 16 : 8, hasAlpha: channels % 2 === 0, resolution: { x: 10, y: 20, unit: "cm" } });
        expect(await readImageMetadataFromSource(input, signal)).toEqual(metadata);
        const image = decodeImage(bytes);
        expect([...image.data]).toEqual(expected);
        const decode = await storedImageDecoder(input, signal);
        const stored = await decode!(input, backing, signal);
        expect(await backing.read(stored.position, image.data.length)).toEqual(image.data);
        if (sixteen) {
            expect([...image.data16!]).toEqual(expected.map(value => value * 257));
            expect(await backing.read(stored.storedData16!.position, image.data16!.byteLength)).toEqual(new Uint8Array(image.data16!.buffer));
        }
    }
});

it("preserves non-byte-aligned 16-bit samples and top-down row order", () => {
    const image = decodeImage(fixture(1, [1, 128, 32768, 65535], false, 2, 2, true));
    expect([...image.data16!].filter((_, i) => i % 4 === 0)).toEqual([1, 128, 32768, 65535]);
    expect([...image.data].filter((_, i) => i % 4 === 0)).toEqual([0, 0, 128, 255]);
});

it("reads metadata using only the bounded source prefix", async () => {
    const header = fixture(4, [], false, 100000, 100000);
    const input = { size: 64 + 100000 * 100000 * 4, read: vi.fn(async (_position: number, length: number) => { const bytes = new Uint8Array(length); bytes.set(header); return bytes; }) };
    expect(await readImageMetadataFromSource(input, signal)).toMatchObject({ width: 100000, height: 100000 });
    expect(input.read.mock.calls).toEqual([[0, 138, { signal }]]);
});

it.each([[4, 0], [8, 0], [12, 0], [12, 5], [20, 7], [24, 2], [28, 13], [28, 1]])("rejects invalid header field %i=%i before storage allocation", async (offset, value) => {
    const bytes = fixture(4, [1, 2, 3, 4, 5, 6, 7, 8]);
    new DataView(bytes.buffer).setUint32(offset, value);
    expect(() => decodeImage(bytes)).toThrow(/VIPS/);
    const input = source(bytes), backing = storage(), decode = await storedImageDecoder(input, signal);
    await expect(decode!(input, backing, signal)).rejects.toThrow(/VIPS/);
    expect(backing.allocate).not.toHaveBeenCalled();
});

it("rejects truncation and unsafe dimensions", async () => {
    const bytes = fixture(4, [1, 2, 3, 4, 5, 6, 7, 8]);
    for (const invalid of [bytes.subarray(0, 63), bytes.subarray(0, -1), fixture(4, [], false, 0xffffffff, 0xffffffff)]) {
        expect(() => decodeImage(invalid)).toThrow(/VIPS/);
        const input = source(invalid), backing = storage(), decode = await storedImageDecoder(input, signal);
        await expect(decode!(input, backing, signal)).rejects.toThrow(/VIPS/);
        expect(backing.allocate).not.toHaveBeenCalled();
    }
});

it("charges decoded storage and checks pixel limits before reading raster data", async () => {
    const bytes = fixture(4, [1, 2, 3, 4, 5, 6, 7, 8], false, 2, 1, true), input = source(bytes), backing = storage();
    const decode = await storedImageDecoder(input, signal);
    expect(() => decodeImage(bytes, { limitInputPixels: 1 })).toThrow(/pixel limit/);
    await expect(decode!(input, backing, signal, { limitInputPixels: 1 })).rejects.toThrow(/pixel limit/);
    expect(backing.allocate).not.toHaveBeenCalled();
    input.read.mockClear();
    backing.allocate.mockImplementation(() => { throw new Error("storage quota"); });
    await expect(decode!(input, backing, signal)).rejects.toThrow("storage quota");
    expect(backing.allocate).toHaveBeenCalledWith(24);
    expect(input.read.mock.calls.map(call => call.slice(0, 2))).toEqual([[0, 64]]);
});

it("bounds wide-row reads and observes cancellation before decoding or writing", async () => {
    const bytes = fixture(4, new Array(4097 * 4).fill(127), false, 4097), input = source(bytes), backing = storage();
    const decode = await storedImageDecoder(input, signal);
    await decode!(input, backing, signal);
    expect(Math.max(...input.read.mock.calls.map(call => call[1]))).toBeLessThanOrEqual(8192);
    const controller = new AbortController();
    input.read.mockImplementation(async (position, length) => {
        if (position >= 64) controller.abort(new Error("stop VIPS"));
        return bytes.subarray(position, position + length);
    });
    backing.write.mockClear();
    await expect(decode!(input, backing, controller.signal)).rejects.toThrow("stop VIPS");
    expect(backing.write).not.toHaveBeenCalled();
    backing.allocate.mockClear();
    await expect(decode!(input, backing, controller.signal)).rejects.toThrow("stop VIPS");
    expect(backing.allocate).not.toHaveBeenCalled();
});
