import { expect, it, vi } from "vitest";
import { decodeImage, readImageMetadata } from "./index.js";
import { readImageMetadataFromSource } from "./metadata-source.js";
import { storedImageDecoder } from "./stored-decoder.js";
import fixtures from "./sf3-rgb.json" with { type: "json" };

// ImageMagick 7.1.2-35 Q16-HDRI, independently checked against authored RGB pixels.
const expected = Uint8Array.from({ length: 16 * 4 }, (_, i) => {
    const pixel = Math.floor(i / 4);
    return [17 * pixel, 255 - 13 * pixel, (29 * pixel) % 256, 255][i % 4]!;
});
const signal = new AbortController().signal;
function source(bytes: Uint8Array) {
    return { size: bytes.length, read: vi.fn(async (position: number, length: number) => bytes.subarray(position, position + length)) };
}
function storage() {
    const bytes = new Uint8Array(100_000);
    return {
        allocate: vi.fn((_length: number) => 0),
        read: vi.fn(async (position: number, length: number) => bytes.slice(position, position + length)),
        write: vi.fn(async (position: number, data: Uint8Array) => { bytes.set(data, position); })
    };
}

it.each(fixtures)("decodes native $depth-bit SF3 RGB by signature in buffered and retained paths", async ({ depth, hex }) => {
    const bytes = Buffer.from(hex, "hex"), input = source(bytes), backing = storage();
    const metadata = readImageMetadata(bytes);
    expect(metadata).toMatchObject({ format: "sf3", width: 4, height: 4, channels: 3, bitsPerSample: depth, depth: depth === 8 ? "uchar" : "ushort", endian: "lsb", hasAlpha: false });
    expect(await readImageMetadataFromSource(input, signal)).toEqual(metadata);
    const image = decodeImage(bytes);
    expect(image.data).toEqual(expected);
    if (depth === 16) expect(image.data16).toEqual(Uint16Array.from(expected, value => value * 257));
    const decoder = await storedImageDecoder(input, signal);
    const stored = await decoder!(input, backing, signal);
    expect(await backing.read(stored.position, 64)).toEqual(expected);
    expect(backing.allocate).toHaveBeenCalledWith(64 * (depth === 16 ? 3 : 1));
    if (depth === 16) expect(await backing.read(stored.storedData16!.position, 128)).toEqual(new Uint8Array(image.data16!.buffer));
});

it("preserves unequal low and high bytes of 16-bit samples", async () => {
    const bytes = Buffer.from(fixtures[1]!.hex, "hex");
    bytes.writeUInt16LE(0x1234, 30); bytes.writeUInt16LE(0xabcd, 32); bytes.writeUInt16LE(0x0102, 34);
    const image = decodeImage(bytes), input = source(bytes), backing = storage();
    expect([...image.data16!.slice(0, 4)]).toEqual([0x1234, 0xabcd, 0x0102, 65535]);
    expect([...image.data.slice(0, 4)]).toEqual([18, 171, 1, 255]);
    const decoder = await storedImageDecoder(input, signal), stored = await decoder!(input, backing, signal);
    expect(await backing.read(stored.storedData16!.position, 8)).toEqual(new Uint8Array(image.data16!.buffer, 0, 8));
});

it.each([
    [15, 1, "header"], [16, 0, "dimensions"], [20, 0, "dimensions"],
    [24, 0, "layers"], [24, 2, "layers"], [28, 4, "layout"], [29, 0x24, "precision"]
] as const)("rejects invalid SF3 %s before allocation", async (offset, value, error) => {
    const bytes = Buffer.from(fixtures[0]!.hex, "hex"); bytes[offset] = value;
    expect(() => decodeImage(bytes)).toThrow(error);
    const input = source(bytes), backing = storage(), decoder = await storedImageDecoder(input, signal);
    await expect(decoder!(input, backing, signal)).rejects.toThrow(error);
    expect(backing.allocate).not.toHaveBeenCalled();
});

it("rejects truncation and unsafe dimensions before allocation", async () => {
    const huge = Buffer.from(fixtures[0]!.hex, "hex"); huge.writeUInt32LE(0xffffffff, 16); huge.writeUInt32LE(0xffffffff, 20);
    for (const bytes of [Buffer.from(fixtures[0]!.hex, "hex").subarray(0, 29), Buffer.from(fixtures[1]!.hex, "hex").subarray(0, -1), huge]) {
        expect(() => decodeImage(bytes)).toThrow(/SF3/);
        const input = source(bytes), backing = storage(), decoder = await storedImageDecoder(input, signal);
        await expect(decoder!(input, backing, signal)).rejects.toThrow(/SF3/);
        expect(backing.allocate).not.toHaveBeenCalled();
    }
});

it("checks pixel and storage limits before reading samples", async () => {
    const bytes = Buffer.from(fixtures[1]!.hex, "hex"), input = source(bytes), backing = storage();
    const decoder = await storedImageDecoder(input, signal);
    expect(() => decodeImage(bytes, { limitInputPixels: 15 })).toThrow(/pixel limit/);
    await expect(decoder!(input, backing, signal, { limitInputPixels: 15 })).rejects.toThrow(/pixel limit/);
    expect(backing.allocate).not.toHaveBeenCalled();
    input.read.mockClear();
    backing.allocate.mockImplementation(() => { throw new Error("storage quota"); });
    await expect(decoder!(input, backing, signal)).rejects.toThrow("storage quota");
    expect(input.read.mock.calls.map(call => call.slice(0, 2))).toEqual([[0, 30]]);
});

it("bounds wide-row reads and honors cancellation before writing decoded pixels", async () => {
    const bytes = Buffer.alloc(30 + 4097 * 6);
    bytes.set(Buffer.from(fixtures[1]!.hex, "hex").subarray(0, 30)); bytes.writeUInt32LE(4097, 16); bytes.writeUInt32LE(1, 20);
    const input = source(bytes), backing = storage(), decoder = await storedImageDecoder(input, signal);
    await decoder!(input, backing, signal);
    expect(Math.max(...input.read.mock.calls.map(call => call[1]))).toBeLessThanOrEqual(6144);
    expect(backing.write.mock.calls.length).toBeGreaterThan(2);
    const controller = new AbortController();
    input.read.mockImplementation(async (position, length) => {
        if (position >= 30) controller.abort(new Error("stop SF3"));
        return bytes.subarray(position, position + length);
    });
    backing.write.mockClear();
    await expect(decoder!(input, backing, controller.signal)).rejects.toThrow("stop SF3");
    expect(backing.write).not.toHaveBeenCalled();
    backing.allocate.mockClear();
    await expect(decoder!(input, backing, controller.signal)).rejects.toThrow("stop SF3");
    expect(backing.allocate).not.toHaveBeenCalled();
});
