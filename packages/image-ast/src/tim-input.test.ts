import { expect, it, vi } from "vitest";
import { decodeImage, decodeImageToStorage, readImageMetadata, readImageMetadataFromSource } from "./index.js";

// Authored direct-color TIMs, qualified against ImageMagick 7.1.2-35.
const fixtures = [
    { hex: "10000000020000001400000000000000020002001f00e003007cff7f", rgba: "ff0000ff00ff00ff0000ffffffffffff" },
    { hex: "1000000003000000180000000000000003000200ff000000ff000000ff112233", rgba: "ff0000ff00ff00ff0000ffff112233ff" }
];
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
        if (!retained) return decodeImage(bytes, { format: "tim" });
        const backing = storage(), image = await decodeImageToStorage(source(bytes), backing, new AbortController().signal, { format: "tim" });
        return { ...image, data: await backing.read(image.position, image.width * image.height * 4) };
    }
    for (const fixture of fixtures) it(`decodes direct-color TIM ${fixture.hex} (retained=${retained})`, async () => {
        const bytes = Buffer.from(fixture.hex, "hex"), before = Buffer.from(bytes);
        const image = await decode(bytes);
        expect(image).toMatchObject({ format: "tim", width: 2, height: 2, hasAlpha: false });
        expect(Buffer.from(image.data).toString("hex")).toBe(fixture.rgba);
        expect(bytes).toEqual(before);
        expect(await readImageMetadataFromSource(source(bytes), new AbortController().signal, { format: "tim" }))
            .toEqual(readImageMetadata(bytes, { format: "tim" }));
    });
    it(`honors RGB555 channel scaling and 24-bit row padding (retained=${retained})`, async () => {
        const rgb555 = Buffer.from("100000000200000010000000110022000200010001000842", "hex");
        expect(Buffer.from((await decode(rgb555)).data).toString("hex")).toBe("080000ff428484ff");
        const padded = Buffer.from("1000000003000000140000001100220002000200112233aa445566bb", "hex");
        expect(await decode(padded)).toMatchObject({ width: 1, height: 2 });
        expect(Buffer.from((await decode(padded)).data).toString("hex")).toBe("112233ff445566ff");
    });
    it(`rejects malformed or unsupported TIMs (retained=${retained})`, async () => {
        const original = Buffer.from(fixtures[0]!.hex, "hex");
        for (const [offset, value] of [[0, 17], [4, 0], [4, 1], [4, 10], [4, 4], [7, 1], [8, 19], [8, 21], [16, 0], [18, 0]]) {
            const bytes = Buffer.from(original); bytes[offset!] = value!;
            await expect(decode(bytes)).rejects.toThrow("TIM");
        }
        for (const length of [0, 7, 19, 27]) await expect(decode(original.subarray(0, length))).rejects.toThrow();
    });
}
it("checks TIM pixel and shared storage limits before raster reads", async () => {
    const bytes = Buffer.from(fixtures[0]!.hex, "hex"), input = source(bytes), backing = storage(), signal = new AbortController().signal;
    expect(() => decodeImage(bytes, { format: "tim", limitInputPixels: 3 })).toThrow("pixel limit");
    await expect(decodeImageToStorage(input, backing, signal, { format: "tim", limitInputPixels: 3 })).rejects.toThrow("pixel limit");
    expect(backing.allocate).not.toHaveBeenCalled();
    backing.allocate.mockImplementation(() => { throw new Error("shared storage limit"); });
    await expect(decodeImageToStorage(input, backing, signal, { format: "tim" })).rejects.toThrow("shared storage limit");
    expect(input.read.mock.calls.every(([position, length]) => position + length <= 20)).toBe(true);
});
it("reads only TIM headers for metadata and preserves cancellation", async () => {
    const bytes = Buffer.from(fixtures[0]!.hex, "hex"), input = source(bytes), backing = storage(), controller = new AbortController();
    await readImageMetadataFromSource(input, controller.signal, { format: "tim" });
    expect(input.read.mock.calls).toEqual([[0, 20, { signal: controller.signal }]]);
    const reason = new Error("cancel TIM");
    backing.write.mockImplementationOnce(async () => { controller.abort(reason); });
    await expect(decodeImageToStorage(input, backing, controller.signal, { format: "tim" })).rejects.toBe(reason);
    input.read.mockClear();
    await expect(decodeImageToStorage(input, backing, controller.signal, { format: "tim" })).rejects.toBe(reason);
    expect(input.read).not.toHaveBeenCalled();
    expect(() => decodeImage(bytes, { format: "tim", signal: controller.signal })).toThrow(reason);
});
it("rejects short retained TIM reads and out-of-range pages", async () => {
    const bytes = Buffer.from(fixtures[0]!.hex, "hex"), signal = new AbortController().signal;
    for (const shortAt of [0, 20, 24]) {
        const input = source(bytes);
        input.read.mockImplementation(async (position, length) => bytes.subarray(position, position + length - Number(position === shortAt)));
        await expect(decodeImageToStorage(input, storage(), signal, { format: "tim" })).rejects.toThrow("TIM");
    }
    for (const page of [-1, 0.5, 1]) {
        expect(() => decodeImage(bytes, { format: "tim", page })).toThrow("TIM page");
        await expect(decodeImageToStorage(source(bytes), storage(), signal, { format: "tim", page })).rejects.toThrow("TIM page");
    }
});
it("bounds TIM transfers to rows and accepts borrowed source ranges", async () => {
    const width = 65535, height = 2, bytes = new Uint8Array(20 + width * height * 2);
    const header = new DataView(bytes.buffer);
    header.setUint32(0, 16, true); header.setUint32(4, 2, true);
    header.setUint32(8, bytes.length - 8, true);
    header.setUint16(16, width, true); header.setUint16(18, height, true);
    for (let offset = 20; offset < bytes.length; offset += 2) bytes[offset] = 31;
    const scratch = new Uint8Array(width * 2), input = source(bytes), backing = storage();
    input.read.mockImplementation(async (position, length) => {
        scratch.fill(0); scratch.set(bytes.subarray(position, position + length)); return scratch.subarray(0, length);
    });
    const image = await decodeImageToStorage(input, backing, new AbortController().signal, { format: "tim" });
    const data = await backing.read(image.position, width * height * 4);
    expect(data.every((value, i) => value === (i % 4 === 0 || i % 4 === 3 ? 255 : 0))).toBe(true);
    expect(input.read.mock.calls.map(([, length]) => length)).toEqual([20, width * 2, width * 2]);
    expect(backing.write.mock.calls.map(([, row]) => row.length)).toEqual([width * 4, width * 4]);
});
