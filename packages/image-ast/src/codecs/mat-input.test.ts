import { expect, it, vi } from "vitest";
import fixture from "../../../../tests/fixtures/media/mat-input.json";
import { decodeImage, readImageMetadata } from "./index.js";
import { readImageMetadataFromSource } from "./metadata-source.js";
import { decodeImageToStorage } from "./source-decode.js";

const bytes = Buffer.from(fixture.input, "base64");
const signal = new AbortController().signal;
function source(data: Uint8Array = bytes) {
    return { size: data.length, read: vi.fn(async (position: number, length: number) => data.subarray(position, position + length)) };
}
function storage() {
    const memory = new Uint8Array(100000);
    return {
        allocate: vi.fn((_length: number) => 0),
        read: vi.fn(async (position: number, length: number) => memory.slice(position, position + length)),
        write: vi.fn(async (position: number, data: Uint8Array) => { memory.set(data, position); })
    };
}

it("decodes MATLAB 5.0 column-major colour planes against independent recorded pixels", async () => {
    const image = decodeImage(bytes), input = source(), backing = storage();
    expect(image).toMatchObject({ format: "mat", width: 64, height: 64, channels: 3, hasAlpha: false });
    for (const { x, y, rgba } of fixture.pixels) expect([...image.data.subarray((y * 64 + x) * 4, (y * 64 + x) * 4 + 4)]).toEqual(rgba);
    expect(await readImageMetadataFromSource(input, signal)).toEqual(readImageMetadata(bytes));
    const retained = await decodeImageToStorage(input, backing, signal);
    expect(await backing.read(retained.position, image.data.length)).toEqual(image.data);
});

// Independent minimal MATLAB v5 arrays, including normal and small data tags.
function mat(width: number, height: number, channels = 3, little = true, small = false) {
    const count = width * height * channels, header = channels === 1 ? 184 : 192;
    const bytes = new Uint8Array(header + (small ? 0 : Math.ceil(count / 8) * 8)), view = new DataView(bytes.buffer);
    bytes.set(new TextEncoder().encode("MATLAB 5.0 MAT-file"));
    view.setUint16(124, 256, little); bytes.set(little ? [73, 77] : [77, 73], 126);
    const words = [14, bytes.length - 136, 6, 8, 9, 0, 5, channels === 1 ? 8 : 12, height, width];
    if (channels !== 1) words.push(channels, 0);
    words.forEach((word, i) => view.setUint32(128 + i * 4, word, little));
    view.setUint16(header - 16, 1, little); view.setUint16(header - 14, 1, little); bytes[header - 12] = 77;
    if (small) { view.setUint16(header - 8, 2, little); view.setUint16(header - 6, count, little); }
    else { view.setUint32(header - 8, 2, little); view.setUint32(header - 4, count, little); }
    for (let i = 0; i < count; i++) bytes[(small ? header - 4 : header) + i] = i % 251;
    return bytes;
}

it.each([true, false])("reads non-square RGB and small grayscale arrays with little endian=%s", async little => {
    const data = mat(3, 2, 3, little), image = decodeImage(data), backing = storage();
    const expected = [0, 6, 12, 255, 2, 8, 14, 255, 4, 10, 16, 255, 1, 7, 13, 255, 3, 9, 15, 255, 5, 11, 17, 255];
    expect([...image.data]).toEqual(expected);
    await decodeImageToStorage(source(data), backing, signal);
    expect([...await backing.read(0, 24)]).toEqual(expected);
    const gray = mat(2, 2, 1, little, true);
    expect([...decodeImage(gray).data]).toEqual([0,0,0,255,2,2,2,255,1,1,1,255,3,3,3,255]);
});

it("only reads headers for metadata and reserves the full decoded image before pixels", async () => {
    const input = source(), backing = storage();
    expect(await readImageMetadataFromSource(input, signal)).toMatchObject({ width: 64, height: 64, format: "mat" });
    expect(input.read.mock.calls.every(([position, length]) => position + length <= 192)).toBe(true);
    expect(input.read.mock.calls.reduce((sum, [, length]) => sum + length, 0)).toBeLessThan(400);
    await expect(decodeImageToStorage(input, backing, signal, { limitInputPixels: 10 })).rejects.toThrow(/pixel limit/);
    expect(backing.allocate).not.toHaveBeenCalled();
    input.read.mockClear();
    backing.allocate.mockImplementation(() => { throw new Error("storage quota"); });
    await expect(decodeImageToStorage(input, backing, signal)).rejects.toThrow("storage quota");
    expect(backing.allocate).toHaveBeenCalledWith(64 * 64 * 4);
    expect(input.read.mock.calls.every(([position, length]) => position + length <= 192)).toBe(true);
});

it.each(["header", "endian", "version", "truncated", "dimensions", "channels", "complex", "compressed", "sample", "length"])("rejects %s corruption before allocating storage", async corruption => {
    const data = bytes.slice(), view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    if (corruption === "header") data[0] = 0;
    if (corruption === "endian") data[126] = 0;
    if (corruption === "version") data[125] = 2;
    if (corruption === "dimensions") view.setUint32(160, 0, true);
    if (corruption === "channels") view.setUint32(168, 4, true);
    if (corruption === "complex") view.setUint32(144, 0x806, true);
    if (corruption === "compressed") view.setUint32(128, 15, true);
    if (corruption === "sample") view.setUint32(184, 9, true);
    if (corruption === "length") view.setUint32(188, 2, true);
    const input = corruption === "truncated" ? data.subarray(0, -1) : data, backing = storage();
    expect(() => decodeImage(input, { format: "mat" })).toThrow(/MAT/);
    await expect(decodeImageToStorage(source(input), backing, signal, { format: "mat" })).rejects.toThrow(/MAT/);
    expect(backing.allocate).not.toHaveBeenCalled();
});

it("bounds tile work across wide rows and checks cancellation after reads", async () => {
    const data = mat(4097, 2), input = source(data), backing = storage();
    await decodeImageToStorage(input, backing, signal);
    expect(await backing.read(0, 4097 * 2 * 4)).toEqual(decodeImage(data).data);
    expect(Math.max(...input.read.mock.calls.map(([, length]) => length))).toBeLessThanOrEqual(128);
    expect(Math.max(...backing.write.mock.calls.map(([, bytes]) => bytes.length))).toBeLessThanOrEqual(256);
    const controller = new AbortController();
    input.read.mockImplementation(async (position, length) => {
        if (position >= 192) controller.abort(new Error("stop MAT"));
        return data.subarray(position, position + length);
    });
    backing.write.mockClear();
    await expect(decodeImageToStorage(input, backing, controller.signal)).rejects.toThrow("stop MAT");
    expect(backing.write).not.toHaveBeenCalled();
    backing.allocate.mockClear();
    await expect(decodeImageToStorage(input, backing, controller.signal)).rejects.toThrow("stop MAT");
    expect(backing.allocate).not.toHaveBeenCalled();
});
