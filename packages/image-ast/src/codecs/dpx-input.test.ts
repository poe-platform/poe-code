import { createHash } from "node:crypto";
import { expect, it, vi } from "vitest";
import reference from "../fixtures/dpx.json" with { type: "json" };
import { decodeImage, readImageMetadata } from "./index.js";
import { readImageMetadataFromSource } from "./metadata-source.js";
import { storedImageDecoder } from "./stored-decoder.js";

const bytes = new Uint8Array(Buffer.from(reference.input, "base64"));
const signal = new AbortController().signal;
function source(input: Uint8Array) {
    return { size: input.length, read: vi.fn(async (position: number, length: number) => input.subarray(position, position + length)) };
}
function storage() {
    const memory = new Uint8Array(200_000); let end = 0;
    return {
        allocate: vi.fn((length: number) => { const position = end; end += length; return position; }),
        write: vi.fn(async (position: number, data: Uint8Array) => { memory.set(data, position); }),
        read: vi.fn(async (position: number, length: number) => memory.slice(position, position + length))
    };
}
it("decodes the recorded DPX fixture in buffered and retained storage", async () => {
    const metadata = readImageMetadata(bytes);
    expect(metadata).toMatchObject({ format: "dpx", width: 64, height: 64, channels: 4, bitsPerSample: 8 });
    const image = decodeImage(bytes), input = source(bytes), backing = storage();
    expect(createHash("sha256").update(image.data).digest("hex")).toBe(reference.sha256);
    for (const {x, y, rgba} of reference.samples) expect([...image.data.slice((y * 64 + x) * 4, (y * 64 + x + 1) * 4)]).toEqual(rgba);
    expect(await readImageMetadataFromSource(input, signal)).toEqual(metadata);
    const decoder = await storedImageDecoder(input, signal);
    const stored = await decoder!(input, backing, signal);
    expect(await backing.read(stored.position, image.data.length)).toEqual(image.data);
});

function fixture(raster: number[], depth = 8, descriptor = 50, little = false, packing = 0, width = 1, height = 1, padding = 0) {
    const input = new Uint8Array(2048 + raster.length), view = new DataView(input.buffer);
    view.setUint32(0, 0x53445058, little); view.setUint32(4, 2048, little);
    view.setUint16(770, 1, little); view.setUint32(772, width, little); view.setUint32(776, height, little);
    input[800] = descriptor; input[803] = depth; view.setUint16(804, packing, little);
    view.setUint32(812, padding, little); input.set(raster, 2048);
    return input;
}
it.each([
    [8, 50, false, 0, [0, 128, 255], [0, 128, 255, 255], undefined],
    [8, 51, true, 0, [0, 128, 255, 64], [0, 128, 255, 64], undefined],
    [8, 52, false, 0, [64, 255, 128, 0], [0, 128, 255, 64], undefined],
    [8, 6, true, 0, [128], [128, 128, 128, 255], undefined],
    [16, 50, false, 0, [0, 1, 128, 0, 255, 255], [0, 128, 255, 255], [1, 32768, 65535, 65535]],
    [16, 50, true, 0, [1, 0, 0, 128, 255, 255], [0, 128, 255, 255], [1, 32768, 65535, 65535]],
    [10, 50, false, 1, [0, 32, 15, 252], [0, 128, 255, 255], [0, 32800, 65535, 65535]],
    [10, 50, true, 1, [252, 15, 32, 0], [0, 128, 255, 255], [0, 32800, 65535, 65535]],
    [10, 50, false, 2, [0, 8, 3, 255], [0, 128, 255, 255], [0, 32800, 65535, 65535]],
    [12, 50, false, 1, [0, 0, 128, 0, 255, 240], [0, 128, 255, 255], [0, 32776, 65535, 65535]],
    [12, 50, true, 1, [0, 0, 0, 128, 240, 255], [0, 128, 255, 255], [0, 32776, 65535, 65535]],
    [12, 50, false, 2, [0, 0, 8, 0, 15, 255], [0, 128, 255, 255], [0, 32776, 65535, 65535]]
] as const)("reads depth %i descriptor %i little-endian %s packing %i", async (depth, descriptor, little, packing, raster, expected, expected16) => {
    const input = fixture([...raster], depth, descriptor, little, packing), image = decodeImage(input);
    expect([...image.data]).toEqual(expected);
    expect(image.data16 && [...image.data16]).toEqual(expected16);
    const src = source(input), backing = storage(), decoder = await storedImageDecoder(src, signal);
    const retained = await decoder!(src, backing, signal);
    expect(await backing.read(retained.position, image.data.length)).toEqual(image.data);
    if (image.data16) expect(await backing.read(retained.storedData16!.position, image.data16.byteLength)).toEqual(new Uint8Array(image.data16.buffer));
});
it("honors element offsets and row padding", async () => {
    const input = fixture([99, 99, 1, 2, 3, 99, 99, 4, 5, 6, 99, 99], 8, 50, false, 0, 1, 2, 2);
    new DataView(input.buffer).setUint32(808, 2050);
    expect([...decodeImage(input).data]).toEqual([1, 2, 3, 255, 4, 5, 6, 255]);
    const src = source(input), backing = storage(), decoder = await storedImageDecoder(src, signal);
    const retained = await decoder!(src, backing, signal);
    expect([...await backing.read(retained.position, 8)]).toEqual([1, 2, 3, 255, 4, 5, 6, 255]);
});
it("reads only the fixed header for metadata", async () => {
    const input = source(bytes);
    expect(await readImageMetadataFromSource(input, signal)).toMatchObject({ width: 64, height: 64 });
    expect(input.read.mock.calls.map(call => call.slice(0, 2))).toEqual([[0, 138], [0, 1664]]);
});
it.each([
    [768, 8, 2], [770, 2, 2], [772, 0, 4], [780, 1, 4], [800, 100, 1], [803, 32, 1], [804, 1, 2], [806, 1, 2], [808, 1, 4], [812, 0xfffffffe, 4]
])("rejects unsupported or invalid DPX field %i before allocation", async (offset, value, size) => {
    const invalid = bytes.slice(), view = new DataView(invalid.buffer);
    if (size === 1) view.setUint8(offset!, value!); else if (size === 2) view.setUint16(offset!, value!); else view.setUint32(offset!, value!);
    expect(() => decodeImage(invalid)).toThrow(/DPX/);
    const src = source(invalid), backing = storage(), decoder = await storedImageDecoder(src, signal);
    await expect(decoder!(src, backing, signal)).rejects.toThrow(/DPX/);
    expect(backing.allocate).not.toHaveBeenCalled();
});
it("rejects truncation and unsafe dimensions before allocation", async () => {
    const huge = bytes.slice(), view = new DataView(huge.buffer); view.setUint32(772, 0xffffffff); view.setUint32(776, 0xffffffff);
    for (const invalid of [bytes.subarray(0, 1663), bytes.subarray(0, -1), huge]) {
        expect(() => decodeImage(invalid)).toThrow(/DPX/);
        const src = source(invalid), backing = storage(), decoder = await storedImageDecoder(src, signal);
        await expect(decoder!(src, backing, signal)).rejects.toThrow(/DPX/);
        expect(backing.allocate).not.toHaveBeenCalled();
    }
});
it("checks pixel limits and reserves all decoded planes before reading samples", async () => {
    const src = source(fixture([0, 1, 128, 0, 255, 255], 16)), backing = storage(), decoder = await storedImageDecoder(src, signal);
    await expect(decoder!(src, backing, signal, {limitInputPixels: 0.5})).rejects.toThrow(/pixel limit/);
    expect(backing.allocate).not.toHaveBeenCalled();
    backing.allocate.mockImplementation(() => { throw new Error("storage quota"); }); src.read.mockClear();
    await expect(decoder!(src, backing, signal)).rejects.toThrow("storage quota");
    expect(backing.allocate).toHaveBeenCalledWith(12);
    expect(src.read.mock.calls.map(call => call.slice(0, 2))).toEqual([[0, 1664]]);
});
it("bounds wide-row work and cancels before decoding or writing", async () => {
    const input = fixture(new Array(4097 * 3).fill(127), 8, 50, false, 0, 4097);
    const src = source(input), backing = storage(), decoder = await storedImageDecoder(src, signal);
    const retained = await decoder!(src, backing, signal);
    expect(await backing.read(retained.position, 4097 * 4)).toEqual(decodeImage(input).data);
    expect(Math.max(...src.read.mock.calls.map(call => call[1]))).toBeLessThanOrEqual(6144);
    const controller = new AbortController();
    src.read.mockImplementation(async (position, length) => {
        if (position >= 2048) controller.abort(new Error("stop DPX"));
        return input.subarray(position, position + length);
    });
    backing.write.mockClear();
    await expect(decoder!(src, backing, controller.signal)).rejects.toThrow("stop DPX");
    expect(backing.write).not.toHaveBeenCalled();
    backing.allocate.mockClear();
    await expect(decoder!(src, backing, controller.signal)).rejects.toThrow("stop DPX");
    expect(backing.allocate).not.toHaveBeenCalled();
});
it.each([6, 50, 51])("preserves 10-bit word boundaries across wide rows (%i)", async descriptor => {
    const channels = descriptor === 6 ? 1 : descriptor === 50 ? 3 : 4, width = 769;
    const raster = new Array(Math.ceil(width * channels / 3) * 4).fill(255);
    const input = fixture(raster, 10, descriptor, false, 1, width);
    const src = source(input), backing = storage(), decoder = await storedImageDecoder(src, signal);
    const retained = await decoder!(src, backing, signal), image = decodeImage(input);
    expect([...image.data16!]).toEqual(new Array(width * 4).fill(65535));
    expect(await backing.read(retained.position, image.data.length)).toEqual(image.data);
    expect(await backing.read(retained.storedData16!.position, image.data16!.byteLength)).toEqual(new Uint8Array(image.data16!.buffer));
});
