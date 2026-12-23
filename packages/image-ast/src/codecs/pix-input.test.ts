import { expect, it, vi } from "vitest";
import { decodeImage, readImageMetadata } from "./index.js";
import { readImageMetadataFromSource } from "./metadata-source.js";
import { decodeImageToStorage } from "./source-decode.js";

const options = { format: "pix", page: 0 } as const;
const signal = new AbortController().signal;
const fixture = Buffer.from("0002000200000000001804332211", "hex");
function source(bytes = fixture) {
    return { size: bytes.length, read: vi.fn(async (position: number, length: number) => bytes.subarray(position, position + length)) };
}
function storage(length = 16) {
    const bytes = new Uint8Array(length);
    return {
        allocate: vi.fn((_length: number) => 0),
        read: vi.fn(async (position: number, count: number) => bytes.slice(position, position + count)),
        write: vi.fn(async (position: number, data: Uint8Array) => { bytes.set(data, position); })
    };
}

it("reads only the PIX header for dimensions and ignores origin offsets", async () => {
    const bytes = Buffer.from(fixture); bytes.writeUInt16BE(13, 4); bytes.writeUInt16BE(29, 6);
    const input = source(bytes);
    expect(readImageMetadata(bytes, options)).toMatchObject({ format: "pix", width: 2, height: 2, channels: 3, hasAlpha: false, bitsPerSample: 8 });
    expect(await readImageMetadataFromSource(input, signal, options)).toEqual(readImageMetadata(bytes, options));
    expect(input.read.mock.calls.map(call => call.slice(0, 2))).toEqual([[0, 10]]);
    expect(Buffer.from(decodeImage(bytes, options).data).toString("hex")).toBe("112233ff".repeat(4));
});

it.each([false, true])("bounds packet reads and raster writes across chunk and row boundaries, literals=%s", async literals => {
    const width = literals ? 2048 : 257, height = literals ? 1 : 17, pixels = width * height;
    const packets = literals ? pixels : Math.ceil(pixels / 255), bytes = Buffer.alloc(10 + packets * 4);
    bytes.writeUInt16BE(width, 0); bytes.writeUInt16BE(height, 2); bytes.writeUInt16BE(24, 8);
    for (let i = 0; i < packets; i++) bytes.set([literals ? 1 : Math.min(255, pixels - i * 255), 51, 34, 17], 10 + i * 4);
    const input = source(bytes), backing = storage(pixels * 4);
    const stored = await decodeImageToStorage(input, backing, signal, options);
    const expected = Buffer.from("112233ff".repeat(pixels), "hex");
    expect(Buffer.from(decodeImage(bytes, options).data)).toEqual(expected);
    expect(Buffer.from(await backing.read(stored.position, pixels * 4))).toEqual(expected);
    expect(backing.allocate).toHaveBeenCalledWith(pixels * 4);
    expect(Math.max(...input.read.mock.calls.map(call => call[1]))).toBeLessThanOrEqual(4096);
    expect(Math.max(...backing.write.mock.calls.map(call => call[1].length))).toBeLessThanOrEqual(4096);
});

it.each([
    "00020002", "0000000200000000001804332211", "0002000000000000001804332211",
    "0002000200000000000804332211", "00020002000000000018043322",
    "0002000200000000001800332211", "0002000200000000001805332211", "0002000200000000001803332211"
])("rejects malformed PIX data: %s", async hex => {
    const bytes = Buffer.from(hex, "hex");
    expect(() => decodeImage(bytes, options)).toThrow("PIX");
    await expect(decodeImageToStorage(source(bytes), storage(), signal, options)).rejects.toThrow("PIX");
});

it("reserves storage and checks pixel limits before reading packets", async () => {
    const input = source(), backing = storage();
    expect(() => decodeImage(fixture, { ...options, limitInputPixels: 3 })).toThrow("pixel limit");
    await expect(decodeImageToStorage(input, backing, signal, { ...options, limitInputPixels: 3 })).rejects.toThrow("pixel limit");
    expect(backing.allocate).not.toHaveBeenCalled();
    input.read.mockClear();
    backing.allocate.mockImplementation(() => { throw new Error("storage quota"); });
    await expect(decodeImageToStorage(input, backing, signal, options)).rejects.toThrow("storage quota");
    expect(input.read.mock.calls.map(call => call.slice(0, 2))).toEqual([[0, 10]]);
});

it("rejects unsupported pages and short source reads", async () => {
    expect(() => decodeImage(fixture, { ...options, page: 1 })).toThrow("page");
    await expect(decodeImageToStorage(source(), storage(), signal, { ...options, page: 1 })).rejects.toThrow("page");
    const input = source();
    input.read.mockImplementation(async (position, length) => fixture.subarray(position, position + length - 1));
    await expect(decodeImageToStorage(input, storage(), signal, options)).rejects.toThrow("PIX");
});

it.each([0, 10])("checks cancellation after reading at %i", async cancelAt => {
    const controller = new AbortController(), input = source(), backing = storage();
    input.read.mockImplementation(async (position, length) => {
        if (position === cancelAt) controller.abort(new Error("stop PIX"));
        return fixture.subarray(position, position + length);
    });
    await expect(decodeImageToStorage(input, backing, controller.signal, options)).rejects.toThrow("stop PIX");
    expect(backing.write).not.toHaveBeenCalled();
    backing.allocate.mockClear();
    await expect(decodeImageToStorage(input, backing, controller.signal, options)).rejects.toThrow("stop PIX");
    expect(backing.allocate).not.toHaveBeenCalled();
    expect(() => decodeImage(fixture, { ...options, signal: controller.signal })).toThrow("stop PIX");
});
