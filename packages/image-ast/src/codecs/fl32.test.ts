import { expect, it, vi } from "vitest";
import { decodeImage, readImageMetadata } from "./index.js";
import { readImageMetadataFromSource } from "./metadata-source.js";
import { storedImageDecoder } from "./stored-decoder.js";

function fixture(channels: number, values: number[], width = 2, height = 1) {
    const bytes = new Uint8Array(16 + values.length * 4), view = new DataView(bytes.buffer);
    bytes.set([70, 76, 51, 50]);
    view.setUint32(4, height, true); view.setUint32(8, width, true); view.setUint32(12, channels, true);
    values.forEach((value, i) => view.setFloat32(16 + i * 4, value, true));
    return bytes;
}

function source(bytes: Uint8Array) {
    return { size: bytes.length, read: vi.fn(async (position: number, length: number) => bytes.subarray(position, position + length)) };
}
function storage() {
    const memory = new Uint8Array(200_000); let end = 0;
    return {
        allocate: vi.fn((length: number) => { const position = end; end += length; return position; }),
        write: vi.fn(async (position: number, bytes: Uint8Array) => { memory.set(bytes, position); }),
        read: vi.fn(async (position: number, length: number) => memory.slice(position, position + length))
    };
}
const signal = new AbortController().signal;

it.each([
    [1, [0.25, 0.75], [64, 64, 64, 255, 191, 191, 191, 255]],
    [2, [0.25, 0.5, 0.75, 1], [64, 64, 64, 128, 191, 191, 191, 255]],
    [3, [1, 0.25, 0, 0, 0.5, 1], [255, 64, 0, 255, 0, 128, 255, 255]],
    [4, [1, 0.25, 0, 0.5, 0, 0.5, 1, 1], [255, 64, 0, 128, 0, 128, 255, 255]]
] as const)("reads FL32 with %i channels in buffered and retained paths", async (channels, values, expected) => {
    const bytes = fixture(channels, [...values]), input = source(bytes), backing = storage();
    const metadata = readImageMetadata(bytes);
    expect(metadata).toMatchObject({ format: "fl32", width: 2, height: 1, channels, depth: "float", bitsPerSample: 32, hasAlpha: channels === 2 || channels === 4 });
    expect(await readImageMetadataFromSource(input, signal)).toEqual(metadata);
    const image = decodeImage(bytes);
    expect([...image.data]).toEqual(expected);
    const decode = await storedImageDecoder(input, signal);
    const stored = await decode!(input, backing, signal);
    expect(await backing.read(stored.position, image.data.length)).toEqual(image.data);
    expect(await backing.read(stored.storedData16!.position, image.data16!.byteLength)).toEqual(new Uint8Array(image.data16!.buffer));
    expect(await backing.read(stored.storedDataFloat!.position, image.dataFloat!.byteLength)).toEqual(new Uint8Array(image.dataFloat!.buffer));
});

it("retains float precision and row order while clamping integer previews", () => {
    const image = decodeImage(fixture(1, [-0.25, 0.5001, 1.5, NaN, Infinity, -Infinity], 3, 2));
    expect([...image.data].filter((_, i) => i % 4 === 0)).toEqual([0, 128, 255, 0, 255, 0]);
    expect([...image.dataFloat!].filter((_, i) => i % 4 === 0)).toEqual([-0.25, Math.fround(0.5001), 1.5, NaN, Infinity, -Infinity]);
});

it("reads dimensions from a bounded prefix without reading raster data", async () => {
    const bytes = fixture(4, [], 100000, 100000);
    const input = { size: 16 + 100000 * 100000 * 16, read: vi.fn(async (_position: number, length: number) => { const prefix = new Uint8Array(length); prefix.set(bytes); return prefix; }) };
    expect(await readImageMetadataFromSource(input, signal)).toMatchObject({ width: 100000, height: 100000 });
    expect(input.read.mock.calls).toEqual([[0, 138, { signal }]]);
});

it.each([
    fixture(0, []), fixture(5, []), fixture(1, [], 0), fixture(1, [], 2, 0),
    fixture(4, [], 0xffffffff, 0xffffffff), fixture(4, [0]), fixture(1, [0, 1]).subarray(0, 15)
])("rejects malformed FL32 before allocating or reading pixels", async bytes => {
    expect(() => decodeImage(bytes)).toThrow(/FL32/);
    const input = source(bytes), backing = storage(), decode = await storedImageDecoder(input, signal);
    await expect(decode!(input, backing, signal)).rejects.toThrow(/FL32/);
    expect(backing.allocate).not.toHaveBeenCalled();
});

it("checks pixel and storage limits before reading samples", async () => {
    const bytes = fixture(4, new Array(8).fill(0)), input = source(bytes), backing = storage();
    const decode = await storedImageDecoder(input, signal);
    expect(() => decodeImage(bytes, { limitInputPixels: 1 })).toThrow(/pixel limit/);
    await expect(decode!(input, backing, signal, { limitInputPixels: 1 })).rejects.toThrow(/pixel limit/);
    expect(backing.allocate).not.toHaveBeenCalled();
    input.read.mockClear();
    backing.allocate.mockImplementation(() => { throw new Error("storage quota"); });
    await expect(decode!(input, backing, signal)).rejects.toThrow("storage quota");
    expect(input.read.mock.calls.map(call => call.slice(0, 2))).toEqual([[0, 16]]);
});

it("bounds wide-row work and stops cancellation before writing samples", async () => {
    const bytes = fixture(4, new Array(4097 * 4).fill(0.5), 4097), input = source(bytes), backing = storage();
    const decode = await storedImageDecoder(input, signal);
    await decode!(input, backing, signal);
    expect(Math.max(...input.read.mock.calls.map(call => call[1]))).toBeLessThanOrEqual(16384);
    const controller = new AbortController();
    input.read.mockImplementation(async (position, length) => {
        if (position >= 16) controller.abort(new Error("stop FL32"));
        return bytes.subarray(position, position + length);
    });
    backing.write.mockClear();
    await expect(decode!(input, backing, controller.signal)).rejects.toThrow("stop FL32");
    expect(backing.write).not.toHaveBeenCalled();
    backing.allocate.mockClear();
    await expect(decode!(input, backing, controller.signal)).rejects.toThrow("stop FL32");
    expect(backing.allocate).not.toHaveBeenCalled();
});
