import { expect, it, vi } from "vitest";
import { decodeImage, decodeImageToStorage, readImageMetadata, readImageMetadataFromSource } from "./portable.js";
import { decodeDdsToStorage, readDdsMetadataFromSource } from "./codecs/dds-input.js";

function fixture(first = 240, second = 10, width = 4, height = 4) {
    const bytes = new Uint8Array(128 + Math.ceil(width / 4) * Math.ceil(height / 4) * 16);
    const view = new DataView(bytes.buffer);
    bytes.set([68, 68, 83, 32]);
    for (const [offset, value] of [[4, 124], [12, height], [16, width], [76, 32], [80, 4], [84, 0x35545844]]) view.setUint32(offset!, value!, true);
    for (let offset = 128; offset < bytes.length; offset += 16)
        bytes.set([first, second, 0x88, 0xc6, 0xfa, 0x88, 0xc6, 0xfa, 0x1f, 0, 0, 0xf8, 0xe4, 0xe4, 0xe4, 0xe4], offset);
    return bytes;
}
const source = (bytes: Uint8Array) => ({ size: bytes.length, read: vi.fn(async (position: number, length: number) => bytes.subarray(position, position + length)) });
function memoryStorage() {
    let data = new Uint8Array();
    return {
        allocate: vi.fn((length: number) => { data = new Uint8Array(length + 13); return 13; }),
        async read(position: number, length: number) { return data.slice(position, position + length); },
        write: vi.fn(async (position: number, bytes: Uint8Array) => { data.set(bytes, position); })
    };
}

// Recorded with @imagemagick/magick-wasm 0.0.47, ImageMagick 7.1.2-37 Q8.
// Reversed RGB565 endpoints still use four colors in BC3; both alpha modes
// exercise every three-bit selector, including selectors crossing byte boundaries.
const references = [
    [240, 10, "0000fff0ff00000a5500aacfaa0055ae0000ff8dff00006c5500aa4baa00552a"],
    [10, 240, "0000ff0aff0000f05500aa38aa0055660000ff94ff0000c25500aa00aa0055ff"],
    [128, 128, "0000ff80ff0000805500aa80aa0055800000ff80ff0000805500aa00aa0055ff"]
] as const;
for (const [first, second, hex] of references) for (const [width, height] of [[4, 4], [5, 7], [517, 5]] as const) {
    it(`decodes BC3 alpha ${first}/${second} and cropped ${width}x${height} blocks in both paths`, async () => {
        const bytes = fixture(first, second, width, height), original = bytes.slice(), block = Buffer.from(hex.repeat(2), "hex");
        const expected = new Uint8Array(width * height * 4);
        for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
            const pixel = ((y % 4) * 4 + x % 4) * 4;
            expected.set(block.subarray(pixel, pixel + 4), (y * width + x) * 4);
        }
        const metadata = { format: "dds", width, height, hasAlpha: true, channels: 4, pages: 1 };
        expect(readImageMetadata(bytes)).toMatchObject(metadata);
        expect(await readImageMetadataFromSource(source(bytes), new AbortController().signal)).toMatchObject(metadata);
        expect(decodeImage(bytes)).toMatchObject({ ...metadata, data: expected });
        const storage = memoryStorage(), input = source(bytes);
        const retained = await decodeImageToStorage(input, storage, new AbortController().signal);
        expect(retained).toMatchObject(metadata);
        expect(await storage.read(retained.position, expected.length)).toEqual(expected);
        expect(storage.allocate).toHaveBeenCalledExactlyOnceWith(expected.length);
        expect(storage.write.mock.calls.every(([, chunk]) => chunk.length <= 2048)).toBe(true);
        expect(bytes).toEqual(original);
    });
}

it("reads BC3 metadata from only the header and preserves opaque alpha channels", async () => {
    const bytes = fixture(255, 0, 517, 5);
    for (let offset = 128; offset < bytes.length; offset += 16) bytes.fill(0, offset + 2, offset + 8);
    const input = source(bytes), storage = memoryStorage(), signal = new AbortController().signal;
    expect(await readDdsMetadataFromSource(input, signal)).toMatchObject({ hasAlpha: true, channels: 4 });
    expect(input.read).toHaveBeenCalledExactlyOnceWith(0, 128, { signal });
    expect(decodeImage(bytes).hasAlpha).toBe(true);
    input.read.mockClear();
    expect(await decodeDdsToStorage(input, storage, signal)).toMatchObject({ hasAlpha: true, channels: 4 });
    expect(input.read.mock.calls.map(([position, length]) => [position, length])).toEqual([[0, 128], [128, 2048], [2176, 32], [2208, 2048], [4256, 32]]);
});

it("rejects truncated BC3 rasters and short retained reads", async () => {
    const bytes = fixture(), storage = memoryStorage(), signal = new AbortController().signal;
    expect(() => decodeImage(bytes.subarray(0, -1))).toThrow("Truncated DDS raster");
    await expect(decodeDdsToStorage(source(bytes.subarray(0, -1)), storage, signal)).rejects.toThrow("Truncated DDS raster");
    expect(storage.allocate).not.toHaveBeenCalled();
    const input = source(bytes);
    input.read.mockImplementation(async (position, length) => bytes.subarray(position, position + length - (position >= 128 ? 1 : 0)));
    await expect(decodeDdsToStorage(input, storage, signal)).rejects.toThrow("Truncated DDS raster");
});

it("charges decoded storage before reading blocks and enforces pixel limits", async () => {
    const bytes = fixture(), input = source(bytes), storage = memoryStorage(), signal = new AbortController().signal;
    expect(() => decodeImage(bytes, { limitInputPixels: 15 })).toThrow("pixel limit");
    await expect(decodeDdsToStorage(input, storage, signal, { limitInputPixels: 15 })).rejects.toThrow("pixel limit");
    expect(storage.allocate).not.toHaveBeenCalled();
    input.read.mockClear();
    storage.allocate.mockImplementation(() => { throw new Error("storage quota"); });
    await expect(decodeDdsToStorage(input, storage, signal)).rejects.toThrow("storage quota");
    expect(input.read).toHaveBeenCalledExactlyOnceWith(0, 128, { signal });
});

it.each(["before", "read", "write"])("preserves cancellation %s retained decoding", async stage => {
    const input = source(fixture()), storage = memoryStorage(), controller = new AbortController();
    const reason = new Error("cancelled");
    if (stage === "before") controller.abort(reason);
    if (stage === "read") input.read.mockImplementation(async (position, length) => {
        if (position >= 128) controller.abort(reason);
        return fixture().subarray(position, position + length);
    });
    if (stage === "write") storage.write.mockImplementation(async () => { controller.abort(reason); });
    await expect(decodeDdsToStorage(input, storage, controller.signal)).rejects.toBe(reason);
    expect(storage.write).toHaveBeenCalledTimes(stage === "write" ? 1 : 0);
    if (stage === "before") expect(storage.allocate).not.toHaveBeenCalled();
});
