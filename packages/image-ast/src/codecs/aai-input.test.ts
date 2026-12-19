import { expect, it, vi } from "vitest";
import { decodeImage, readImageMetadata } from "./index.js";
import { readImageMetadataFromSource } from "./metadata-source.js";
import { decodeImageToStorage } from "./source-decode.js";

// Recorded with @imagemagick/magick-wasm 0.0.47, explicit AAI input / RGBA output.
// Its AAI reader exposes RGB even when the stored fourth byte is non-opaque.
const bytes = Buffer.from("0300000002000000030901014a320e12915b1b23d88428001fad35fe66d642ff", "hex");
const expected = Buffer.from("010903ff0e324aff1b5b91ff2884d8ff35ad1fff42d666ff", "hex");
const options = { format: "aai" } as const;
const signal = new AbortController().signal;
function source(data = bytes) {
    return { size: data.length, read: vi.fn(async (position: number, length: number) => data.subarray(position, position + length)) };
}
function storage() {
    const memory = new Uint8Array(40000);
    return {
        allocate: vi.fn((_length: number) => 0),
        read: vi.fn(async (position: number, length: number) => memory.slice(position, position + length)),
        write: vi.fn(async (position: number, data: Uint8Array) => { memory.set(data, position); })
    };
}

it("decodes non-square AAI with recorded channel and row order in both paths", async () => {
    const image = decodeImage(bytes, options), input = source(), backing = storage();
    expect(image).toMatchObject({ format: "aai", width: 3, height: 2, channels: 3, hasAlpha: false });
    expect(Buffer.from(image.data)).toEqual(expected);
    expect(await readImageMetadataFromSource(input, signal, options)).toEqual(readImageMetadata(bytes, options));
    const retained = await decodeImageToStorage(input, backing, signal, options);
    expect(Buffer.from(await backing.read(retained.position, 24))).toEqual(expected);
});

it("reads only headers for metadata and selects concatenated frames", async () => {
    const second = Buffer.from("0100000001000000332211fe", "hex");
    const input = source(Buffer.concat([bytes, second]));
    expect(await readImageMetadataFromSource(input, signal, options)).toMatchObject({ width: 3, height: 2, pages: 2 });
    expect(input.read.mock.calls.map(call => call.slice(0, 2))).toEqual([[0, 8], [bytes.length, 8]]);
    expect([...decodeImage(Buffer.concat([bytes, second]), { ...options, page: 1 }).data]).toEqual([17, 34, 51, 255]);
    const backing = storage();
    await decodeImageToStorage(input, backing, signal, { ...options, page: 1 });
    expect([...await backing.read(0, 4)]).toEqual([17, 34, 51, 255]);
    expect(() => decodeImage(bytes, { ...options, page: 1 })).toThrow(/page/);
});

it("does not mistake a 64-pixel-wide AAI header for a BMP DIB header", () => {
    const data = Buffer.alloc(8 + 64 * 4); data.writeUInt32LE(64); data.writeUInt32LE(1, 4);
    expect(decodeImage(data, options)).toMatchObject({ format: "aai", width: 64, height: 1 });
});

it.each([bytes.subarray(0, 7), bytes.subarray(0, -1), Buffer.alloc(8), Buffer.from("ffffffffffffffff", "hex")])("rejects corrupt input before reserving storage", async data => {
    expect(() => decodeImage(data, options)).toThrow(/AAI/);
    const backing = storage();
    await expect(decodeImageToStorage(source(data), backing, signal, options)).rejects.toThrow(/AAI/);
    expect(backing.allocate).not.toHaveBeenCalled();
});

it("checks pixel limits and charges decoded storage before reading pixels", async () => {
    const input = source(), backing = storage();
    expect(() => decodeImage(bytes, { ...options, limitInputPixels: 1 })).toThrow(/pixel limit/);
    await expect(decodeImageToStorage(input, backing, signal, { ...options, limitInputPixels: 1 })).rejects.toThrow(/pixel limit/);
    expect(backing.allocate).not.toHaveBeenCalled();
    input.read.mockClear();
    backing.allocate.mockImplementation(() => { throw new Error("storage quota"); });
    await expect(decodeImageToStorage(input, backing, signal, options)).rejects.toThrow("storage quota");
    expect(backing.allocate).toHaveBeenCalledWith(24);
    expect(input.read.mock.calls.map(call => call.slice(0, 2))).toEqual([[0, 8]]);
});

it("bounds wide-row work and checks cancellation after reads and before allocation", async () => {
    const data = Buffer.alloc(8 + 4097 * 4); data.writeUInt32LE(4097); data.writeUInt32LE(1, 4);
    const input = source(data), backing = storage();
    await decodeImageToStorage(input, backing, signal, options);
    expect(Math.max(...input.read.mock.calls.map(call => call[1]))).toBeLessThanOrEqual(8192);
    const controller = new AbortController();
    input.read.mockImplementation(async (position, length) => {
        if (position >= 8) controller.abort(new Error("stop AAI"));
        return data.subarray(position, position + length);
    });
    backing.write.mockClear();
    await expect(decodeImageToStorage(input, backing, controller.signal, options)).rejects.toThrow("stop AAI");
    expect(backing.write).not.toHaveBeenCalled();
    backing.allocate.mockClear();
    await expect(decodeImageToStorage(input, backing, controller.signal, options)).rejects.toThrow("stop AAI");
    expect(backing.allocate).not.toHaveBeenCalled();
});
