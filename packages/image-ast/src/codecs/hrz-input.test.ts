import { createHash } from "node:crypto";
import { expect, it, vi } from "vitest";
import { decodeImage, readImageMetadata } from "./index.js";
import { readImageMetadataFromSource } from "./metadata-source.js";
import { decodeImageToStorage } from "./source-decode.js";
// Recorded with @imagemagick/magick-wasm 0.0.47 (ImageMagick 7.1.2-37 Q8).
const reference = {
    "sha256": "836aea5550becee48803ebb31a4ab086cc888f951ad0dfc7609894c243c89e66",
    "samples": [
        {
            "index": 0,
            "rgba": [
                0,
                52,
                105,
                255
            ]
        },
        {
            "index": 1,
            "rgba": [
                158,
                211,
                4,
                255
            ]
        },
        {
            "index": 21,
            "rgba": [
                207,
                0,
                52,
                255
            ]
        },
        {
            "index": 255,
            "rgba": [
                101,
                154,
                207,
                255
            ]
        },
        {
            "index": 256,
            "rgba": [
                28,
                81,
                134,
                255
            ]
        },
        {
            "index": 257,
            "rgba": [
                186,
                239,
                32,
                255
            ]
        },
        {
            "index": 30720,
            "rgba": [
                32,
                85,
                138,
                255
            ]
        },
        {
            "index": 61439,
            "rgba": [
                138,
                190,
                243,
                255
            ]
        }
    ]
};

const bytes = Uint8Array.from({ length: 256 * 240 * 3 }, (_, i) => (i * 13 + Math.floor(i / 768) * 7) % 256);
const options = { format: "hrz" } as const;
const signal = new AbortController().signal;
function source(data = bytes) {
    return { size: data.length, read: vi.fn(async (position: number, length: number) => data.subarray(position, position + length)) };
}
function storage() {
    const memory = new Uint8Array(256 * 240 * 4);
    return {
        allocate: vi.fn((_length: number) => 0),
        read: vi.fn(async (position: number, length: number) => memory.slice(position, position + length)),
        write: vi.fn(async (position: number, data: Uint8Array) => { memory.set(data, position); })
    };
}

it("decodes fixed HRZ rows and six-bit RGB samples like the recorded reference", async () => {
    const buffered = decodeImage(bytes, options), input = source(), backing = storage();
    expect(buffered).toMatchObject({ format: "hrz", width: 256, height: 240, channels: 3, hasAlpha: false, bitsPerSample: 8 });
    const retained = await decodeImageToStorage(input, backing, signal, options);
    for (const data of [buffered.data, await backing.read(retained.position, 256 * 240 * 4)]) {
        expect(createHash("sha256").update(data).digest("hex")).toBe(reference.sha256);
        for (const { index, rgba } of reference.samples) expect([...data.subarray(index * 4, index * 4 + 4)]).toEqual(rgba);
    }
    expect(input.read.mock.calls).toHaveLength(240);
    expect(Math.max(...input.read.mock.calls.map(call => call[1]))).toBe(768);
    expect(Math.max(...backing.write.mock.calls.map(call => call[1].length))).toBe(1024);
});

it("reads fixed metadata without reading pixels or guessing HRZ from unrelated bytes", async () => {
    const input = source();
    expect(await readImageMetadataFromSource(input, signal, options)).toEqual(readImageMetadata(bytes, options));
    expect(input.read).not.toHaveBeenCalled();
    expect(() => decodeImage(bytes)).toThrow();
});

it("ignores trailing bytes after the single HRZ raster", () => {
    const extended = new Uint8Array(bytes.length + 10); extended.set(bytes);
    expect(Buffer.from(decodeImage(extended, options).data).equals(Buffer.from(decodeImage(bytes, options).data))).toBe(true);
});

it.each([0, 767, bytes.length - 1])("rejects truncated HRZ (%i bytes) before allocation", async length => {
    const backing = storage();
    expect(() => decodeImage(bytes.subarray(0, length), options)).toThrow();
    await expect(decodeImageToStorage(source(bytes.subarray(0, length)), backing, signal, options)).rejects.toThrow("HRZ");
    expect(backing.allocate).not.toHaveBeenCalled();
});

it("enforces pixel limits and reserves storage before reading any pixels", async () => {
    const input = source(), backing = storage();
    expect(() => decodeImage(bytes, { ...options, limitInputPixels: 1 })).toThrow("pixel limit");
    await expect(decodeImageToStorage(input, backing, signal, { ...options, limitInputPixels: 1 })).rejects.toThrow("pixel limit");
    expect(backing.allocate).not.toHaveBeenCalled();
    backing.allocate.mockImplementation(() => { throw new Error("storage quota"); });
    await expect(decodeImageToStorage(input, backing, signal, options)).rejects.toThrow("storage quota");
    expect(backing.allocate).toHaveBeenCalledWith(256 * 240 * 4);
    expect(input.read).not.toHaveBeenCalled();
});

it("rejects a short retained row instead of publishing incomplete pixels", async () => {
    const input = source(), backing = storage();
    input.read.mockResolvedValue(bytes.subarray(0, 767));
    await expect(decodeImageToStorage(input, backing, signal, options)).rejects.toThrow("HRZ");
    expect(backing.write).not.toHaveBeenCalled();
});

it("honors cancellation before allocation and after a pending row read", async () => {
    const controller = new AbortController(), input = source(), backing = storage();
    input.read.mockImplementation(async (position, length) => {
        controller.abort(new Error("stop HRZ"));
        return bytes.subarray(position, position + length);
    });
    await expect(decodeImageToStorage(input, backing, controller.signal, options)).rejects.toThrow("stop HRZ");
    expect(backing.write).not.toHaveBeenCalled();
    backing.allocate.mockClear();
    await expect(decodeImageToStorage(input, backing, controller.signal, options)).rejects.toThrow("stop HRZ");
    expect(backing.allocate).not.toHaveBeenCalled();
    expect(() => decodeImage(bytes, { ...options, signal: controller.signal })).toThrow("stop HRZ");
});
