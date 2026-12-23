import { expect, it, vi } from "vitest";
import { decodeImage, decodeImageToStorage, readImageMetadata, readImageMetadataFromSource } from "./index.js";
import fixtures from "./fixtures/sfw-input.json";

// Authored 8x8 pixels, qualified against ImageMagick 6.9.12 Q16-HDRI.
function source(bytes: Uint8Array) {
    return { size: bytes.length, read: vi.fn(async (position: number, length: number) => bytes.subarray(position, position + length)) };
}
function backing() {
    let bytes = new Uint8Array();
    return { allocate: vi.fn((length: number) => { const start = bytes.length; const next = new Uint8Array(start + length); next.set(bytes); bytes = next; return start; }),
        read: async (position: number, length: number) => bytes.slice(position, position + length),
        write: async (position: number, data: Uint8Array) => { bytes.set(data, position); } };
}
for (const retained of [false, true]) {
    async function decode(bytes: Uint8Array) {
        if (!retained) return decodeImage(bytes);
        const storage = backing(), image = await decodeImageToStorage(source(bytes), storage, new AbortController().signal);
        return { ...image, data: await storage.read(image.position, image.width * image.height * 4) };
    }
    it(`decodes SFW94 with native row order and preserves JPEG controls (retained=${retained})`, async () => {
        for (const fixture of fixtures) {
            const bytes = Buffer.from(fixture.input, "hex"), before = Buffer.from(bytes);
            const format = fixture.name.startsWith("SFW") ? "sfw" : "jpeg";
            const image = await decode(bytes);
            expect(image).toMatchObject({ width: 8, height: 8, format, hasAlpha: false });
            expect(Buffer.from(image.data)).toEqual(Buffer.from(fixture.expected, "hex"));
            expect(bytes).toEqual(before);
            const metadata = retained ? await readImageMetadataFromSource(source(bytes), new AbortController().signal) : readImageMetadata(bytes);
            expect(metadata).toMatchObject({ width: 8, height: 8, format });
            if (format === "sfw") { expect(image).not.toHaveProperty("jpegSource", expect.anything()); expect(image).not.toHaveProperty("storedJpegSource", expect.anything()); }
        }
    });
    it(`rejects truncated SFW headers, markers and entropy (retained=${retained})`, async () => {
        const bytes = Buffer.from(fixtures[0]!.input, "hex");
        for (const length of [5, 36, 39, 44, 120, bytes.length - 6]) await expect(decode(bytes.subarray(0, length))).rejects.toThrow();
        for (const [offset, value] of [[5, 66], [40, 0], [41, 1], [61, 0xff], [62, 0xff]] as const) {
            const invalid = Buffer.from(bytes); invalid[offset] = value;
            await expect(decode(invalid)).rejects.toThrow();
        }
    });
}
it("bounds SFW reads, checks pixel limits before allocation, and preserves cancellation and storage refusal", async () => {
    const bytes = Buffer.from(fixtures[0]!.input, "hex"), input = source(bytes), storage = backing(), controller = new AbortController();
    expect(() => decodeImage(bytes, { limitInputPixels: 63 })).toThrow("pixel limit");
    await expect(decodeImageToStorage(input, storage, controller.signal, { limitInputPixels: 63 })).rejects.toThrow("pixel limit");
    expect(storage.allocate).not.toHaveBeenCalled();
    storage.allocate.mockImplementationOnce(() => { throw new Error("storage refused"); });
    await expect(decodeImageToStorage(input, storage, controller.signal)).rejects.toThrow("storage refused");
    const scratch = new Uint8Array(4096);
    input.read.mockImplementation(async (position, length) => { expect(length).toBeLessThanOrEqual(4096); scratch.set(bytes.subarray(position, position + length)); return scratch.subarray(0, length); });
    const image = await decodeImageToStorage(input, storage, controller.signal);
    expect(Buffer.from(await storage.read(image.position, 256))).toEqual(Buffer.from(fixtures[0]!.expected, "hex"));
    input.read.mockImplementationOnce(async (position, length) => bytes.subarray(position, position + length - 1));
    await expect(decodeImageToStorage(input, backing(), controller.signal)).rejects.toThrow("Truncated");
    const reason = new Error("SFW cancelled");
    input.read.mockImplementationOnce(async (position, length) => { controller.abort(reason); return bytes.subarray(position, position + length); });
    await expect(decodeImageToStorage(input, backing(), controller.signal)).rejects.toBe(reason);
    expect(() => decodeImage(bytes, { signal: controller.signal })).toThrow(reason);
});

it("reads SFW headers crossing source pages and cancels during scanning or row reversal", async () => {
    const original = Buffer.from(fixtures[0]!.input, "hex");
    const bytes = Buffer.concat([original.subarray(0, 38), Buffer.alloc(4056), original.subarray(38)]);
    const storage = backing(), input = source(bytes), controller = new AbortController();
    const image = await decodeImageToStorage(input, storage, controller.signal, { format: "sfw" });
    expect(Buffer.from(await storage.read(image.position, 256))).toEqual(Buffer.from(fixtures[0]!.expected, "hex"));
    expect(Buffer.from(decodeImage(bytes, { format: "sfw" }).data)).toEqual(Buffer.from(fixtures[0]!.expected, "hex"));
    const reason = new Error("cancel SFW scan");
    input.read.mockImplementation(async (position, length) => { if (position >= 4096) controller.abort(reason); return bytes.subarray(position, position + length); });
    await expect(decodeImageToStorage(input, backing(), controller.signal)).rejects.toBe(reason);
    for (const page of [-1, 1, 0.5]) {
        expect(() => decodeImage(original, { page })).toThrow("SFW page");
        await expect(decodeImageToStorage(source(original), backing(), new AbortController().signal, { page })).rejects.toThrow("SFW page");
    }
    const flipController = new AbortController(), flipStorage = backing(), read = flipStorage.read;
    flipStorage.read = async (position, length) => { if (length === 32) flipController.abort(reason); return read(position, length); };
    await expect(decodeImageToStorage(source(original), flipStorage, flipController.signal)).rejects.toBe(reason);
});

it("does not skip a JPEG start after an overlapping SFW header prefix", async () => {
    const original = Buffer.from(fixtures[0]!.input, "hex"), bytes = Buffer.concat([original.subarray(0, 38), Uint8Array.of(255, 200), original.subarray(38)]);
    expect(Buffer.from(decodeImage(bytes).data)).toEqual(Buffer.from(fixtures[0]!.expected, "hex"));
    const storage = backing(), image = await decodeImageToStorage(source(bytes), storage, new AbortController().signal);
    expect(Buffer.from(await storage.read(image.position, 256))).toEqual(Buffer.from(fixtures[0]!.expected, "hex"));
});
