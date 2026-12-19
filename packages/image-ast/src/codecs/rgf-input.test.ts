import { createHash } from "node:crypto";
import { expect, it, vi } from "vitest";
import { decodeImage, readImageMetadata } from "./index.js";
import { readImageMetadataFromSource } from "./metadata-source.js";
import { decodeImageToStorage } from "./source-decode.js";
import reference from "./rgf-reference.json" with { type: "json" };

const options = { format: "rgf" } as const;
const signal = new AbortController().signal;
const bytes = Uint8Array.of(9, 3, 0x81, 0xfe, 0x42, 0xff, 0x24, 0x00);
function source(data = bytes) {
    return { size: data.length, read: vi.fn(async (position: number, length: number) => data.subarray(position, position + length)) };
}
function storage(size = 9 * 3 * 4) {
    const memory = new Uint8Array(size);
    return {
        allocate: vi.fn((_length: number) => 0),
        read: vi.fn(async (position: number, length: number) => memory.slice(position, position + length)),
        write: vi.fn(async (position: number, data: Uint8Array) => { memory.set(data, position); })
    };
}

it.each(reference.fixtures)("decodes $name like the recorded independent RGF reader", async fixture => {
    const encoded = fixture.base64 ? Uint8Array.from(Buffer.from(fixture.base64, "base64")) : Uint8Array.from({ length: 2 + 32 * 255 }, (_, i) => i < 2 ? 255 : (i * 37) % 256);
    const buffered = decodeImage(encoded, options), input = source(encoded), backing = storage(fixture.width * fixture.height * 4);
    expect(buffered).toMatchObject({ format: "rgf", width: fixture.width, height: fixture.height, channels: 1, hasAlpha: false, bitsPerSample: 1 });
    const retained = await decodeImageToStorage(input, backing, signal, options);
    for (const data of [buffered.data, await backing.read(retained.position, fixture.width * fixture.height * 4)]) {
        expect(createHash("sha256").update(data).digest("hex")).toBe(fixture.sha256);
        for (const { index, rgba } of fixture.samples) expect([...data.subarray(index * 4, index * 4 + 4)]).toEqual(rgba);
    }
    expect(input.read.mock.calls).toHaveLength(fixture.height + 1);
    expect(Math.max(...input.read.mock.calls.map(call => call[1]))).toBeLessThanOrEqual(32);
    expect(Math.max(...backing.write.mock.calls.map(call => call[1].length))).toBeLessThanOrEqual(1020);
});

it("reads only the two-byte header for metadata and requires an explicit coder", async () => {
    const input = source();
    expect(await readImageMetadataFromSource(input, signal, options)).toEqual(readImageMetadata(bytes, options));
    expect(input.read.mock.calls.map(call => call.slice(0, 2))).toEqual([[0, 2]]);
    expect(() => decodeImage(bytes)).toThrow();
});

it.each([[], [9], [0, 1, 0], [1, 0, 0], [9, 3, 0, 0, 0, 0, 0]].map(data => [data]))("rejects invalid or truncated RGF %j before allocation", async data => {
    const encoded = Uint8Array.from(data), backing = storage();
    expect(() => decodeImage(encoded, options)).toThrow();
    await expect(decodeImageToStorage(source(encoded), backing, signal, options)).rejects.toThrow("RGF");
    expect(backing.allocate).not.toHaveBeenCalled();
});

it("checks pixel limits and reserves decoded storage before reading rows", async () => {
    const input = source(), backing = storage();
    expect(() => decodeImage(bytes, { ...options, limitInputPixels: 1 })).toThrow("pixel limit");
    await expect(decodeImageToStorage(input, backing, signal, { ...options, limitInputPixels: 1 })).rejects.toThrow("pixel limit");
    expect(backing.allocate).not.toHaveBeenCalled();
    input.read.mockClear();
    backing.allocate.mockImplementation(() => { throw new Error("storage quota"); });
    await expect(decodeImageToStorage(input, backing, signal, options)).rejects.toThrow("storage quota");
    expect(backing.allocate).toHaveBeenCalledWith(108);
    expect(input.read.mock.calls.map(call => call.slice(0, 2))).toEqual([[0, 2]]);
});

it("rejects short retained rows", async () => {
    const input = source(), backing = storage();
    input.read.mockImplementation(async (position, length) => bytes.subarray(position, position + (position ? length - 1 : length)));
    await expect(decodeImageToStorage(input, backing, signal, options)).rejects.toThrow("Truncated RGF");
    expect(backing.write).not.toHaveBeenCalled();
});

it.each([0, 2])("honors cancellation after reading at offset %i", async cancelAt => {
    const controller = new AbortController(), input = source(), backing = storage();
    input.read.mockImplementation(async (position, length) => {
        if (position === cancelAt) controller.abort(new Error("stop RGF"));
        return bytes.subarray(position, position + length);
    });
    await expect(decodeImageToStorage(input, backing, controller.signal, options)).rejects.toThrow("stop RGF");
    expect(backing.write).not.toHaveBeenCalled();
    if (cancelAt === 0) expect(backing.allocate).not.toHaveBeenCalled();
    backing.allocate.mockClear();
    await expect(decodeImageToStorage(input, backing, controller.signal, options)).rejects.toThrow("stop RGF");
    expect(backing.allocate).not.toHaveBeenCalled();
    expect(() => decodeImage(bytes, { ...options, signal: controller.signal })).toThrow("stop RGF");
});
