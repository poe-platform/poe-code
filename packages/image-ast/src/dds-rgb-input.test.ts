import { expect, it, vi } from "vitest";
import { decodeImage, decodeImageToStorage, readImageMetadata, readImageMetadataFromSource } from "./portable.js";
import { decodeDdsToStorage, readDdsMetadataFromSource } from "./codecs/dds-input.js";

function fixture(alpha: boolean, width = 3, height = 2, padding = 8) {
    const pitch = width * 4 + padding;
    const bytes = new Uint8Array(128 + pitch * height);
    const view = new DataView(bytes.buffer);
    bytes.set([68, 68, 83, 32]);
    for (const [offset, value] of [[4, 124], [8, 0x100f], [12, height], [16, width], [20, pitch], [76, 32], [80, alpha ? 0x41 : 0x40], [88, 32], [92, 0xff], [96, 0xff00], [100, 0xff0000], [104, alpha ? 0xff000000 : 0], [108, 0x1000]]) view.setUint32(offset!, value!, true);
    bytes.fill(0xee, 128);
    const pixels = new Uint8Array(width * height * 4);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
        const sample = [x % 256, (y * 47 + x) % 256, (x * 31 + y) % 256, (x + y) % 256];
        bytes.set(sample, 128 + y * pitch + x * 4);
        pixels.set([...sample.slice(0, 3), alpha ? sample[3]! : 255], (y * width + x) * 4);
    }
    return { bytes, pixels };
}
const source = (bytes: Uint8Array) => ({ size: bytes.length, read: vi.fn(async (position: number, length: number): Promise<Uint8Array> => Buffer.from(bytes.buffer, bytes.byteOffset + position, Math.min(length, bytes.length - position))) });
function memoryStorage() {
    let data = new Uint8Array();
    return {
        allocate: vi.fn((length: number) => { data = new Uint8Array(length + 13); return 13; }),
        async read(position: number, length: number) { return data.slice(position, position + length); },
        write: vi.fn(async (position: number, bytes: Uint8Array) => { data.set(bytes, position); })
    };
}

for (const alpha of [false, true]) for (const width of [3, 1025]) {
    it(`reads uncompressed ${alpha ? "RGBA" : "RGBX"} DDS with padded ${width}-pixel rows`, async () => {
        const { bytes, pixels } = fixture(alpha, width), original = bytes.slice();
        const metadata = { format: "dds", width, height: 2, hasAlpha: alpha, channels: alpha ? 4 : 3, bitsPerSample: 8 };
        expect(readImageMetadata(bytes)).toMatchObject(metadata);
        expect(await readImageMetadataFromSource(source(bytes), new AbortController().signal)).toMatchObject(metadata);
        const image = decodeImage(bytes);
        expect(image).toMatchObject(metadata);
        expect(image.data).toEqual(pixels);
        const storage = memoryStorage();
        const retained = await decodeImageToStorage(source(bytes), storage, new AbortController().signal);
        expect(retained).toMatchObject(metadata);
        expect(await storage.read(retained.position, pixels.length)).toEqual(pixels);
        expect(bytes).toEqual(original);
        expect(storage.allocate).toHaveBeenCalledExactlyOnceWith(pixels.length);
        expect(storage.write.mock.calls.every(([, chunk]) => chunk.length <= 4096)).toBe(true);
    });
}

it("reads RGB metadata from the header and bounds retained reads even with wide padded rows", async () => {
    const { bytes } = fixture(false, 1025, 2, 8192), input = source(bytes);
    await readDdsMetadataFromSource(input, new AbortController().signal);
    expect(input.read).toHaveBeenCalledExactlyOnceWith(0, 128, expect.anything());
    input.read.mockClear();
    await decodeDdsToStorage(input, memoryStorage(), new AbortController().signal);
    expect(input.read.mock.calls.map(([position, length]) => [position, length])).toEqual([
        [0, 128], [128, 4096], [4224, 4], [12420, 4096], [16516, 4]
    ]);
});

it("uses packed rows when the DDS pitch flag is absent and retains an opaque alpha channel", () => {
    const { bytes, pixels } = fixture(true, 3, 2, 0), view = new DataView(bytes.buffer);
    view.setUint32(8, 0x1007, true);
    view.setUint32(20, 1, true);
    for (let i = 3; i < pixels.length; i += 4) bytes[128 + i] = pixels[i] = 255;
    expect(decodeImage(bytes)).toMatchObject({ hasAlpha: true, channels: 4, data: pixels });
});

it.each([[20, 11, "pitch"], [88, 24, "pixel format"], [92, 0xffff, "pixel format"], [104, 0xff, "pixel format"], [12, 0, "dimensions"], [112, 0x200, "cube or volume"]] as const)(
    "rejects invalid RGB DDS header field %i", async (offset, value, error) => {
        const { bytes } = fixture(true);
        new DataView(bytes.buffer).setUint32(offset, value, true);
        const storage = memoryStorage();
        expect(() => decodeImage(bytes)).toThrow(error);
        await expect(decodeDdsToStorage(source(bytes), storage, new AbortController().signal)).rejects.toThrow(error);
        expect(storage.allocate).not.toHaveBeenCalled();
    }
);

it("rejects truncated rasters and short retained reads", async () => {
    const { bytes } = fixture(true), storage = memoryStorage();
    expect(() => readImageMetadata(bytes.subarray(0, bytes.length - 1))).toThrow("Truncated DDS raster");
    await expect(decodeDdsToStorage(source(bytes.subarray(0, bytes.length - 1)), storage, new AbortController().signal)).rejects.toThrow("Truncated DDS raster");
    expect(storage.allocate).not.toHaveBeenCalled();
    const input = source(bytes);
    input.read.mockImplementation(async (position, length) => bytes.subarray(position, position + length - (position >= 128 ? 1 : 0)));
    await expect(decodeDdsToStorage(input, storage, new AbortController().signal)).rejects.toThrow("Truncated DDS raster");
});

it("enforces pixel limits before allocation and cancellation between retained chunks", async () => {
    const { bytes } = fixture(false, 1025), storage = memoryStorage();
    expect(() => decodeImage(bytes, { limitInputPixels: 10 })).toThrow("pixel limit");
    await expect(decodeDdsToStorage(source(bytes), storage, new AbortController().signal, { limitInputPixels: 10 })).rejects.toThrow("pixel limit");
    expect(storage.allocate).not.toHaveBeenCalled();
    const controller = new AbortController();
    storage.write.mockImplementation(async () => { controller.abort(new Error("cancelled")); });
    await expect(decodeDdsToStorage(source(bytes), storage, controller.signal)).rejects.toThrow("cancelled");
    expect(storage.write).toHaveBeenCalledTimes(1);
});
