import { expect, it, vi } from "vitest";
import { decodeImage, decodeImageToStorage, readImageMetadataFromSource } from "./index.js";

// Independently authored packets, qualified against ImageMagick 7.1.2-35.
const fixtures = [
    { hex: "04000100000009000100015501aa01ff00", gray: [0, 85, 170, 255], height: 1 },
    { hex: "0400010000000600040055aaff00", gray: [0, 85, 170, 255], height: 1 },
    { hex: "04000200000005008211822200060004ff80400000", gray: [17, 17, 34, 34, 255, 128, 64, 0], height: 2 }
];
const source = (bytes: Uint8Array) => ({ size: bytes.length, read: vi.fn(async (position: number, length: number) => bytes.subarray(position, position + length)) });
function storage() {
    let data = new Uint8Array();
    return {
        allocate: vi.fn((length: number) => { data = new Uint8Array(length); return 0; }),
        write: vi.fn(async (position: number, bytes: Uint8Array) => { data.set(bytes, position); }),
        read: vi.fn(async (position: number, length: number) => data.slice(position, position + length))
    };
}
for (const retained of [false, true]) {
    async function decode(bytes: Uint8Array) {
        if (!retained) return decodeImage(bytes, { format: "cut" });
        const backing = storage(), image = await decodeImageToStorage(source(bytes), backing, new AbortController().signal, { format: "cut" });
        return { ...image, data: await backing.read(image.position, image.width * image.height * 4) };
    }
    for (const fixture of fixtures) it(`decodes CUT ${fixture.hex} (retained=${retained})`, async () => {
        const bytes = Buffer.from(fixture.hex, "hex"), before = Buffer.from(bytes);
        const image = await decode(bytes);
        expect(image).toMatchObject({ format: "cut", width: 4, height: fixture.height, hasAlpha: false });
        expect([...image.data]).toEqual(fixture.gray.flatMap(gray => [gray, gray, gray, 255]));
        expect(bytes).toEqual(before);
    });
    it(`rejects truncated packets and rows crossing their declared bounds (retained=${retained})`, async () => {
        for (const hex of [
            "0400010000", // header
            "0000010000000600040055aaff00", // zero width
            "0400010001000600040055aaff00", // reserved word
            "0400010000000600040055aaff", // missing terminator
            "0400010000000500040055aaff00", // row length too short
            "0400010000000700040055aaff00", // row length too long
            "0400010000000300851100", // repeat crosses width
            "0400010000000700050055aaff1100", // literal crosses width
            "0400010000000300831100", // short row
            "0400010000000300840001", // no terminator
            "04000100000002008400" // zero-valued repeat is not a terminator
        ]) await expect(decode(Buffer.from(hex, "hex"))).rejects.toThrow("CUT");
    });
}
it("checks pixel and shared storage limits before decoding CUT packets", async () => {
    const bytes = Buffer.from(fixtures[0]!.hex, "hex"), input = source(bytes), backing = storage(), signal = new AbortController().signal;
    expect(() => decodeImage(bytes, { format: "cut", limitInputPixels: 3 })).toThrow("pixel limit");
    await expect(decodeImageToStorage(input, backing, signal, { format: "cut", limitInputPixels: 3 })).rejects.toThrow("pixel limit");
    expect(backing.allocate).not.toHaveBeenCalled();
    backing.allocate.mockImplementation(() => { throw new Error("shared storage limit"); });
    await expect(decodeImageToStorage(input, backing, signal, { format: "cut" })).rejects.toThrow("shared storage limit");
    expect(input.read.mock.calls.every(([position, length]) => position + length <= 6)).toBe(true);
});
it("reads only the header for metadata and preserves cancellation during retained decoding", async () => {
    const bytes = Buffer.from(fixtures[2]!.hex, "hex"), input = source(bytes), backing = storage(), controller = new AbortController();
    expect(await readImageMetadataFromSource(input, controller.signal, { format: "cut" })).toMatchObject({ width: 4, height: 2, format: "cut", size: bytes.length });
    expect(input.read.mock.calls).toEqual([[0, 6, { signal: controller.signal }]]);
    const cancelled = new Error("cancel CUT");
    backing.write.mockImplementationOnce(async () => { controller.abort(cancelled); });
    await expect(decodeImageToStorage(input, backing, controller.signal, { format: "cut" })).rejects.toBe(cancelled);
    input.read.mockClear();
    await expect(decodeImageToStorage(input, backing, controller.signal, { format: "cut" })).rejects.toBe(cancelled);
    expect(input.read).not.toHaveBeenCalled();
});
it("bounds retained CUT transfers and supports borrowed source ranges", async () => {
    const width = 65535, packets: number[] = [];
    for (let remaining = width; remaining > 0; remaining -= 127) packets.push(128 | Math.min(127, remaining), 85);
    packets.push(0);
    const bytes = Uint8Array.from([255, 255, 1, 0, 0, 0, packets.length & 255, packets.length >> 8, ...packets]);
    const input = source(bytes), backing = storage(), scratch = new Uint8Array(packets.length);
    input.read.mockImplementation(async (position, length) => {
        scratch.fill(0); scratch.set(bytes.subarray(position, position + length)); return scratch.subarray(0, length);
    });
    const image = await decodeImageToStorage(input, backing, new AbortController().signal, { format: "cut" });
    const data = await backing.read(image.position, width * 4);
    expect(data.every((value, i) => value === (i % 4 === 3 ? 255 : 85))).toBe(true);
    expect(Math.max(...input.read.mock.calls.map(([, length]) => length))).toBeLessThanOrEqual(65535);
    expect(Math.max(...backing.write.mock.calls.map(([, bytes]) => bytes.length))).toBeLessThanOrEqual(65535 * 4);
});
it("rejects short retained CUT reads and out-of-range pages", async () => {
    const bytes = Buffer.from(fixtures[0]!.hex, "hex"), signal = new AbortController().signal;
    for (const shortAt of [0, 6, 8]) {
        const input = source(bytes);
        input.read.mockImplementation(async (position, length) => bytes.subarray(position, position + length - Number(position === shortAt)));
        await expect(decodeImageToStorage(input, storage(), signal, { format: "cut" })).rejects.toThrow("CUT");
    }
    for (const page of [-1, 0.5, 1]) {
        expect(() => decodeImage(bytes, { format: "cut", page })).toThrow("CUT page");
        await expect(decodeImageToStorage(source(bytes), storage(), signal, { format: "cut", page })).rejects.toThrow("CUT page");
    }
});
it("rejects impossible CUT dimensions before allocating decoded storage", async () => {
    const input = source(Uint8Array.of(255, 255, 255, 255, 0, 0)), backing = storage();
    await expect(decodeImageToStorage(input, backing, new AbortController().signal, { format: "cut" })).rejects.toThrow("CUT");
    expect(backing.allocate).not.toHaveBeenCalled();
});
