import { expect, it, vi } from "vitest";
import { decodeImage, decodeImageToStorage, readImageMetadataFromSource } from "./index.js";

// Independently authored CT records; expected pixels qualified with ImageMagick 7.1.2-35.
function fixture(gray = false, width = gray ? 3 : 2) {
    const bytes = new Uint8Array(2048 + (width + width % 2) * 2 * (gray ? 1 : 3));
    bytes.set(new TextEncoder().encode("CT"), 80);
    bytes[1024] = 0; bytes[1025] = gray ? 1 : 3; bytes[1027] = gray ? 8 : 7;
    bytes.set(new TextEncoder().encode("1.00000000E+001.00000000E+00"), 1028);
    bytes.set(new TextEncoder().encode("000000000002" + String(width).padStart(12, "0")), 1056);
    if (width <= 3) bytes.set(gray ? [0, 85, 170, 99, 255, 128, 64, 77] : [255, 0, 0, 255, 0, 0, 0, 17, 0, 34, 255, 51], 2048);
    return bytes;
}
const source = (bytes: Uint8Array) => ({ size: bytes.length, read: vi.fn(async (position: number, length: number) => bytes.subarray(position, position + length)) });
function storage() {
    let data = new Uint8Array();
    return {
        allocate: vi.fn((length: number) => { data = new Uint8Array(length); return 0; }),
        write: vi.fn(async (position: number, bytes: Uint8Array) => { data.set(bytes, position); }),
        read: async (position: number, length: number) => data.slice(position, position + length)
    };
}
for (const retained of [false, true]) {
    async function decode(bytes: Uint8Array) {
        if (!retained) return decodeImage(bytes, { format: "sct" });
        const backing = storage(), image = await decodeImageToStorage(source(bytes), backing, new AbortController().signal, { format: "sct" });
        return { ...image, data: await backing.read(image.position, image.width * image.height * 4) };
    }
    for (const gray of [false, true]) it(`decodes SCT planes and padding (gray=${gray}, retained=${retained})`, async () => {
        const bytes = fixture(gray), before = bytes.slice(), image = await decode(bytes);
        expect(image).toMatchObject({ format: "sct", width: gray ? 3 : 2, height: 2, hasAlpha: false });
        expect(Buffer.from(image.data).toString("hex")).toBe(gray ? "000000ff555555ffaaaaaaffffffffff808080ff404040ff" : "ff0000ff00ff00ff0000ffff112233ff");
        expect(bytes).toEqual(before);
    });
    it(`rejects malformed and unsupported SCT records (retained=${retained})`, async () => {
        for (const [offset, value] of [[80, 76], [81, 87], [1025, 4], [1025, 0], [1026, 1], [1027, 8], [1067, 0], [1067, 48], [1079, 120]]) {
            const bytes = fixture(); bytes[offset!] = value!;
            await expect(decode(bytes)).rejects.toThrow("SCT");
        }
        for (const length of [0, 81, 1079, 2047, 2059]) await expect(decode(fixture().subarray(0, length))).rejects.toThrow();
        const huge = fixture(); huge.set(new TextEncoder().encode("999999999999999999999999"), 1056);
        await expect(decode(huge)).rejects.toThrow("SCT");
    });
}
it("checks SCT pixel and shared storage limits before raster reads", async () => {
    const bytes = fixture(), input = source(bytes), backing = storage(), signal = new AbortController().signal;
    expect(() => decodeImage(bytes, { format: "sct", limitInputPixels: 3 })).toThrow("pixel limit");
    await expect(decodeImageToStorage(input, backing, signal, { format: "sct", limitInputPixels: 3 })).rejects.toThrow("pixel limit");
    expect(backing.allocate).not.toHaveBeenCalled();
    backing.allocate.mockImplementation(() => { throw new Error("shared storage limit"); });
    await expect(decodeImageToStorage(input, backing, signal, { format: "sct" })).rejects.toThrow("shared storage limit");
    expect(input.read.mock.calls.every(([position, length]) => position + length <= 1080)).toBe(true);
});
it("reads SCT metadata without pixels and preserves cancellation", async () => {
    const bytes = fixture(), input = source(bytes), backing = storage(), controller = new AbortController();
    expect(await readImageMetadataFromSource(input, controller.signal, { format: "sct" })).toMatchObject({ width: 2, height: 2, format: "sct", size: bytes.length });
    expect(input.read.mock.calls).toEqual([[0, 1080, { signal: controller.signal }]]);
    const reason = new Error("cancel SCT");
    backing.write.mockImplementationOnce(async () => { controller.abort(reason); });
    await expect(decodeImageToStorage(input, backing, controller.signal, { format: "sct" })).rejects.toBe(reason);
    input.read.mockClear();
    await expect(decodeImageToStorage(input, backing, controller.signal, { format: "sct" })).rejects.toBe(reason);
    expect(input.read).not.toHaveBeenCalled();
    expect(() => decodeImage(bytes, { format: "sct", signal: controller.signal })).toThrow(reason);
});
it("bounds SCT transfers and consumes borrowed planes before the next read", async () => {
    const bytes = fixture(false, 8193), input = source(bytes), backing = storage(), scratch = new Uint8Array(4096);
    bytes.fill(85, 2048);
    input.read.mockImplementation(async (position, length) => {
        scratch.fill(0); scratch.set(bytes.subarray(position, position + length)); return scratch.subarray(0, length);
    });
    const image = await decodeImageToStorage(input, backing, new AbortController().signal, { format: "sct" });
    const data = await backing.read(image.position, image.width * image.height * 4);
    expect(data.every((value, i) => value === (i % 4 === 3 ? 255 : 85))).toBe(true);
    expect(Math.max(...input.read.mock.calls.map(([, length]) => length))).toBeLessThanOrEqual(4096);
    expect(Math.max(...backing.write.mock.calls.map(([, bytes]) => bytes.length))).toBeLessThanOrEqual(16384);
});
it("rejects short SCT reads and invalid page selections", async () => {
    const bytes = fixture(), signal = new AbortController().signal;
    for (const shortAt of [0, 2048, 2050, 2052]) {
        const input = source(bytes);
        input.read.mockImplementation(async (position, length) => bytes.subarray(position, position + length - Number(position === shortAt)));
        await expect(decodeImageToStorage(input, storage(), signal, { format: "sct" })).rejects.toThrow("SCT");
    }
    for (const page of [-1, 0.5, 1]) {
        expect(() => decodeImage(bytes, { format: "sct", page })).toThrow("SCT page");
        await expect(decodeImageToStorage(source(bytes), storage(), signal, { format: "sct", page })).rejects.toThrow("SCT page");
    }
});
