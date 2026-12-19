import { expect, it, vi } from "vitest";
import { decodeImage, readImageMetadata } from "./index.js";
import { readImageMetadataFromSource } from "./metadata-source.js";
import { decodeImageToStorage } from "./source-decode.js";
import reference from "./mtv-reference.json";

// Recorded ImageMagick 7.1.2-35 MTV readback: 8x3 chart, RGB bytes.
const bytes = Buffer.from(reference.input, "hex");
const expected = Buffer.from(reference.rgb, "hex");
const options = { format: "mtv" } as const;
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

it("decodes the recorded MTV chart through buffered and retained inputs", async () => {
    const image = decodeImage(bytes, options), input = source(), backing = storage();
    expect(image).toMatchObject({ format: "mtv", width: 8, height: 3, channels: 3, hasAlpha: false });
    expect(Buffer.from(image.data.filter((_, i) => i % 4 !== 3))).toEqual(expected);
    expect(image.data.filter((_, i) => i % 4 === 3).every(value => value === 255)).toBe(true);
    expect(await readImageMetadataFromSource(input, signal, options)).toEqual(readImageMetadata(bytes, options));
    const retained = await decodeImageToStorage(input, backing, signal, options);
    expect(await backing.read(retained.position, 96)).toEqual(image.data);
});

it("reads only header bytes for metadata and selects concatenated frames", async () => {
    // A whitespace-valued first sample must not be consumed as header padding.
    const second = Buffer.concat([Buffer.from("1 1\n"), Buffer.from([10, 32, 13])]);
    const input = source(Buffer.concat([bytes, second]));
    expect(await readImageMetadataFromSource(input, signal, options)).toMatchObject({ width: 8, height: 3, pages: 2 });
    expect(input.read.mock.calls.every(([position, length]) => length === 1 && (position < 4 || position >= bytes.length && position < bytes.length + 4))).toBe(true);
    expect([...decodeImage(Buffer.concat([bytes, second]), { ...options, page: 1 }).data]).toEqual([10, 32, 13, 255]);
    const backing = storage();
    await decodeImageToStorage(input, backing, signal, { ...options, page: 1 });
    expect([...await backing.read(0, 4)]).toEqual([10, 32, 13, 255]);
    expect(() => decodeImage(bytes, { ...options, page: 2 })).toThrow(/page/);
});

it.each([bytes.subarray(0, 3), bytes.subarray(0, -1), Buffer.from("0 3\n"), Buffer.from("-1 1\n"), Buffer.from("1 1 1\n"), Buffer.from("9007199254740991 3\n"), Buffer.from("1".repeat(65))])("rejects malformed MTV before reserving storage", async data => {
    expect(() => decodeImage(data, options)).toThrow(/MTV/);
    const backing = storage();
    await expect(decodeImageToStorage(source(data), backing, signal, options)).rejects.toThrow(/MTV/);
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
    expect(backing.allocate).toHaveBeenCalledWith(96);
    expect(input.read.mock.calls.every(([position, length]) => position + length <= 4)).toBe(true);
});

it("bounds wide-row work and respects cancellation after reads and before allocation", async () => {
    const header = Buffer.from("4097 1\n"), data = Buffer.concat([header, Buffer.alloc(4097 * 3, 71)]);
    const input = source(data), backing = storage();
    await decodeImageToStorage(input, backing, signal, options);
    expect(Math.max(...input.read.mock.calls.map(call => call[1]))).toBeLessThanOrEqual(8192);
    expect(Math.max(...backing.write.mock.calls.map(call => call[1].length))).toBeLessThanOrEqual(8192);
    const controller = new AbortController();
    input.read.mockImplementation(async (position, length) => {
        if (position >= header.length) controller.abort(new Error("stop MTV"));
        return data.subarray(position, position + length);
    });
    backing.write.mockClear();
    await expect(decodeImageToStorage(input, backing, controller.signal, options)).rejects.toThrow("stop MTV");
    expect(backing.write).not.toHaveBeenCalled();
    backing.allocate.mockClear();
    await expect(decodeImageToStorage(input, backing, controller.signal, options)).rejects.toThrow("stop MTV");
    expect(backing.allocate).not.toHaveBeenCalled();
});
