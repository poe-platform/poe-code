import { expect, it, vi } from "vitest";
import { decodeImage, decodeImageToStorage, readImageMetadataFromSource } from "./index.js";
// GIMP XCF v0: all integers and absolute offsets are big endian, 32 bits.
// Retained 2x2 fixtures qualified with ImageMagick 7.1.2-35 Q16-HDRI.
function xcfFixture(alpha = true): Uint8Array {
    const bytes = new Uint8Array(alpha ? 173 : 168), view = new DataView(bytes.buffer);
    bytes.set(new TextEncoder().encode("gimp xcf file\0"));
    const words = (offset: number, ...values: number[]) => values.forEach((value, i) => view.setUint32(offset + i * 4, value));
    words(14, 2, 2, 0); // Canvas width, height, RGB base type.
    words(26, 17, 1); bytes[34] = 1; // Compression property: one byte, RLE.
    words(35, 0, 0, 55, 0, 0); // Property end, layer offset, layer/channel list ends.
    words(55, 2, 2, alpha ? 1 : 0, 6); // Layer dimensions/type and name length.
    bytes.set(new TextEncoder().encode("layer\0"), 71);
    words(77, 6, 4, 255, 8, 4, 1, 0, 0); // Full opacity, visible, property end.
    words(109, 117, 0); // Hierarchy offset, no mask.
    words(117, 2, 2, alpha ? 4 : 3, 137, 0); // Hierarchy and level-offset list.
    words(137, 2, 2, 153, 0); // Full-size level and tile-offset list.
    // Each plane is a literal packet: 256 - 252 = four samples.
    bytes.set([252, 255, 0, 0, 23, 252, 0, 255, 0, 71, 252, 0, 0, 255, 139], 153);
    if (alpha) bytes.set([252, 255, 128, 64, 0], 168);
    return bytes;
}
const xcfRgba = "ff0000ff00ff00800000ff4017478b00";
const xcfRgb = "ff0000ff00ff00ff0000ffff17478bff";


for (const retained of [false, true]) for (const alpha of [false, true]) {
    it(`decodes retained XCF pixels (alpha=${alpha}, storage=${retained})`, async () => {
        const bytes = xcfFixture(alpha), before = bytes.slice();
        let data = new Uint8Array();
        const storage = { allocate: (length: number) => { data = new Uint8Array(length); return 0; },
            read: async (position: number, length: number) => data.slice(position, position + length),
            write: async (position: number, chunk: Uint8Array) => { data.set(chunk, position); } };
        const source = { size: bytes.length, read: vi.fn(async (position: number, length: number) => bytes.subarray(position, position + length)) };
        const image = retained ? await decodeImageToStorage(source, storage, new AbortController().signal) : decodeImage(bytes);
        expect(image).toMatchObject({ format: "xcf", width: 2, height: 2, hasAlpha: alpha });
        expect(Buffer.from("data" in image ? image.data : data).toString("hex")).toBe(alpha ? xcfRgba : xcfRgb);
        expect(bytes).toEqual(before);
        expect(await readImageMetadataFromSource(source, new AbortController().signal)).toMatchObject({ format: "xcf", width: 2, height: 2, hasAlpha: alpha });
    });
}

function backing() {
    let data = new Uint8Array();
    return { allocate: vi.fn((length: number) => { data = new Uint8Array(length); return 0; }),
        read: async (position: number, length: number) => data.slice(position, position + length),
        write: vi.fn(async (position: number, chunk: Uint8Array) => { data.set(chunk, position); }) };
}
const source = (bytes: Uint8Array) => ({ size: bytes.length, read: vi.fn(async (position: number, length: number) => bytes.subarray(position, position + length)) });

for (const retained of [false, true]) {
    async function decode(bytes: Uint8Array) {
        if (!retained) return decodeImage(bytes, { format: "xcf" });
        const storage = backing(), image = await decodeImageToStorage(source(bytes), storage, new AbortController().signal, { format: "xcf" });
        return { ...image, data: await storage.read(image.position, image.width * image.height * 4) };
    }
    it(`rejects truncated and unsupported XCF records (storage=${retained})`, async () => {
        for (const length of [0, 13, 25, 34, 54, 76, 116, 136, 152, 172]) {
            await expect(decode(xcfFixture().subarray(0, length))).rejects.toThrow();
        }
        for (const [offset, value] of [
            [9, 118], [17, 0], [25, 1], [29, 18], [34, 0], [58, 1], [62, 1], [66, 2],
            [76, 1], [88, 128], [100, 0], [108, 1], [116, 1], [128, 3],
            [132, 1], [136, 1], [140, 1], [148, 1], [152, 1], [153, 251]
        ]) {
            const bytes = xcfFixture(); bytes[offset!] = value!;
            await expect(decode(bytes)).rejects.toThrow("XCF");
        }
        for (const offset of [30, 39, 43, 47, 51, 69, 81, 109, 129, 145]) {
            const bytes = xcfFixture(); new DataView(bytes.buffer).setUint32(offset, 0xffffffff);
            await expect(decode(bytes)).rejects.toThrow("XCF");
        }
    });
    it(`decodes XCF repeat and extended RLE packets (storage=${retained})`, async () => {
        for (const packet of [[3, 71], [127, 0, 4, 71], [128, 0, 4, 71, 71, 71, 71]]) {
            const bytes = new Uint8Array(153 + packet.length * 4);
            bytes.set(xcfFixture().subarray(0, 153));
            for (let c = 0; c < 4; c++) bytes.set(packet, 153 + c * packet.length);
            expect((await decode(bytes)).data).toEqual(new Uint8Array(16).fill(71));
        }
        for (const packet of [[127, 0, 0], [128, 0, 0], [127, 0, 5], [128, 0, 5]]) {
            const bytes = xcfFixture(); bytes.set(packet, 153);
            await expect(decode(bytes)).rejects.toThrow("XCF RLE");
        }
    });
}

it("admits XCF dimensions and storage before decoding and preserves cancellation", async () => {
    const bytes = xcfFixture(), input = source(bytes), storage = backing(), controller = new AbortController();
    expect(() => decodeImage(bytes, { limitInputPixels: 3 })).toThrow("pixel limit");
    await expect(decodeImageToStorage(input, storage, controller.signal, { limitInputPixels: 3 })).rejects.toThrow("pixel limit");
    expect(storage.allocate).not.toHaveBeenCalled();
    storage.allocate.mockImplementationOnce(() => { throw new Error("storage refused"); });
    await expect(decodeImageToStorage(input, storage, controller.signal)).rejects.toThrow("storage refused");
    expect(storage.write).not.toHaveBeenCalled();
    for (const page of [-1, 0.5, 1]) {
        expect(() => decodeImage(bytes, { page })).toThrow("XCF page");
        await expect(decodeImageToStorage(input, storage, controller.signal, { page })).rejects.toThrow("XCF page");
    }
    const reason = new Error("cancel XCF");
    storage.write.mockImplementationOnce(async () => { controller.abort(reason); });
    await expect(decodeImageToStorage(input, storage, controller.signal)).rejects.toBe(reason);
    input.read.mockClear();
    await expect(decodeImageToStorage(input, storage, controller.signal)).rejects.toBe(reason);
    expect(input.read).not.toHaveBeenCalled();
    expect(() => decodeImage(bytes, { signal: controller.signal })).toThrow(reason);
});

it("decodes XCF edge tiles with bounded transfers and borrowed input buffers", async () => {
    const width = 65, height = 65, tiles = [64 * 64, 64, 64, 1];
    const bytes = new Uint8Array(165 + tiles.reduce((sum, pixels) => sum + 4 * (pixels + 3), 0));
    bytes.set(xcfFixture().subarray(0, 145));
    const view = new DataView(bytes.buffer);
    for (const offset of [14, 55, 117, 137]) { view.setUint32(offset, width); view.setUint32(offset + 4, height); }
    let cursor = 165;
    for (let index = 0; index < tiles.length; index++) {
        view.setUint32(145 + index * 4, cursor);
        for (let channel = 0; channel < 4; channel++) {
            bytes[cursor++] = 128; view.setUint16(cursor, tiles[index]!); cursor += 2;
            bytes.fill(20 + index * 4 + channel, cursor, cursor + tiles[index]!); cursor += tiles[index]!;
        }
    }
    const input = source(bytes), scratch = new Uint8Array(4096), storage = backing();
    input.read.mockImplementation(async (position, length) => {
        scratch.fill(0); scratch.set(bytes.subarray(position, position + length)); return scratch.subarray(0, length);
    });
    const image = await decodeImageToStorage(input, storage, new AbortController().signal), data = await storage.read(image.position, width * height * 4);
    expect(data).toEqual(decodeImage(bytes).data);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
        const tile = Math.floor(y / 64) * 2 + Math.floor(x / 64);
        expect([...data.subarray((y * width + x) * 4, (y * width + x + 1) * 4)]).toEqual([20, 21, 22, 23].map(value => value + tile * 4));
    }
    expect(Math.max(...input.read.mock.calls.map(([, length]) => length))).toBeLessThanOrEqual(4096);
    expect(Math.max(...storage.write.mock.calls.map(([, chunk]) => chunk.length))).toBeLessThanOrEqual(256);
    input.read.mockImplementation(async (position, length) => bytes.subarray(position, position + length - 1));
    await expect(decodeImageToStorage(input, backing(), new AbortController().signal)).rejects.toThrow("Truncated");
});
