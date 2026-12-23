import { expect, it, vi } from "vitest";
import { decodeImage, decodeImageToStorage, readImageMetadata, readImageMetadataFromSource } from "./index.js";

// JPEG and exact RGBA recorded with ImageMagick 7.1.2-35 Q16-HDRI.
const jpeg = Buffer.from("/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAMCAgICAgMCAgIDAwMDBAYEBAQEBAgGBgUGCQgKCgkICQkKDA8MCgsOCwkJDRENDg8QEBEQCgwSExIQEw8QEBD/2wBDAQMDAwQDBAgEBAgQCwkLEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBD/wAARCAADAAMDAREAAhEBAxEB/8QAFAABAAAAAAAAAAAAAAAAAAAAB//EABwQAAICAgMAAAAAAAAAAAAAAAEDAgQABRESIf/EABUBAQEAAAAAAAAAAAAAAAAAAAYH/8QAHxEBAQABAwUBAAAAAAAAAAAAAQIDBAYRAAUHEiEV/9oADAMBAAIRAxEAPwA/29Cona3EqT1guwyERyfAJEDC2n8obs7DH5mg1jOHEsyM47SReD2uapA+ArwAHAB1fts+MNp737FoNyd80Zk1eqwYcuWyrxl5LxRV36Y6iBqlqvWTlVfq9f/Z", "base64");
const rgba = Buffer.from("e82b25ff126ae6ff1f67ddffef410effe92c0eff2362edff0fc578ffea3723ffdd3721ff", "hex");
function chunk(id: string, payload: Uint8Array): Buffer {
    const bytes = Buffer.alloc(8 + payload.length + payload.length % 2);
    bytes.write(id); bytes.writeUInt32BE(payload.length, 4); bytes.set(payload, 8);
    return bytes;
}
function djvu(...chunks: Uint8Array[]): Buffer {
    return Buffer.concat([Buffer.from("AT&T"), chunk("FORM", Buffer.concat([Buffer.from("DJVU"), ...chunks]))]);
}
const info = chunk("INFO", Buffer.from("000300031a0048001601", "hex"));
const background = chunk("BGjp", jpeg);
const source = (bytes: Uint8Array) => ({ size: bytes.length, read: vi.fn(async (position: number, length: number) => bytes.subarray(position, position + length)) });
function backing() {
    let bytes = new Uint8Array();
    return { allocate: vi.fn((length: number) => { const start = bytes.length; const next = new Uint8Array(start + length); next.set(bytes); bytes = next; return start; }),
        read: async (position: number, length: number) => bytes.slice(position, position + length),
        write: vi.fn(async (position: number, data: Uint8Array) => { bytes.set(data, position); }) };
}
for (const retained of [false, true]) {
    async function decode(bytes: Uint8Array) {
        if (!retained) return decodeImage(bytes);
        const storage = backing(), image = await decodeImageToStorage(source(bytes), storage, new AbortController().signal);
        return { ...image, data: await storage.read(image.position, image.width * image.height * 4) };
    }
    it(`reads a JPEG DJVU page with exact pixels (retained=${retained})`, async () => {
        for (const bytes of [djvu(info, background), djvu(info, chunk("ANTa", Uint8Array.of(42)), background)]) {
            const before = bytes.slice(), image = await decode(bytes);
            expect(image).toMatchObject({ width: 3, height: 3, format: "djvu", hasAlpha: false });
            expect(Buffer.from(image.data)).toEqual(rgba);
            expect(bytes).toEqual(before);
            const metadata = retained ? await readImageMetadataFromSource(source(bytes), new AbortController().signal) : readImageMetadata(bytes);
            expect(metadata).toMatchObject({ width: 3, height: 3, format: "djvu" });
        }
        expect(Buffer.from((await decode(jpeg)).data)).toEqual(rgba);
    });
    it(`rejects truncated and unsupported DJVU pages (retained=${retained})`, async () => {
        const valid = djvu(info, background);
        for (const length of [4, 15, 23, 33, valid.length - 1]) await expect(decode(valid.subarray(0, length))).rejects.toThrow();
        const badInfo = Buffer.from(info); badInfo.writeUInt16BE(4, 8);
        const largeChunk = Buffer.from(valid); largeChunk.writeUInt32BE(0xffffffff, 38);
        const multi = Buffer.from(valid); multi.write("DJVM", 12);
        for (const bytes of [djvu(info), djvu(background), djvu(info, background, background), djvu(info, info, background), djvu(badInfo, background), largeChunk, multi,
            djvu(info, chunk("BGjp", Uint8Array.of(1, 2, 3))), djvu(info, background, chunk("Sjbz", Uint8Array.of(0)))]) {
            await expect(decode(bytes)).rejects.toThrow();
        }
    });
}
it("admits DJVU pixels before allocation and preserves storage refusal and cancellation", async () => {
    const bytes = djvu(info, background), input = source(bytes), storage = backing(), controller = new AbortController();
    expect(() => decodeImage(bytes, { limitInputPixels: 8 })).toThrow("pixel limit");
    await expect(decodeImageToStorage(input, storage, controller.signal, { limitInputPixels: 8 })).rejects.toThrow("pixel limit");
    expect(storage.allocate).not.toHaveBeenCalled();
    storage.allocate.mockImplementationOnce(() => { throw new Error("storage refused"); });
    await expect(decodeImageToStorage(input, storage, controller.signal)).rejects.toThrow("storage refused");
    for (const page of [-1, 1, 0.5]) {
        expect(() => decodeImage(bytes, { page })).toThrow("DJVU page");
        await expect(decodeImageToStorage(input, storage, controller.signal, { page })).rejects.toThrow("DJVU page");
    }
    const reason = new Error("DJVU cancelled");
    input.read.mockImplementationOnce(async (position, length) => { controller.abort(reason); return bytes.subarray(position, position + length); });
    await expect(decodeImageToStorage(input, storage, controller.signal)).rejects.toBe(reason);
    expect(() => decodeImage(bytes, { signal: controller.signal })).toThrow(reason);
});

it("skips large annotations with bounded borrowed reads and rejects short source reads", async () => {
    const bytes = djvu(info, chunk("ANTa", new Uint8Array(65537)), background), input = source(bytes);
    const scratch = new Uint8Array(4096);
    input.read.mockImplementation(async (position, length) => {
        expect(length).toBeLessThanOrEqual(4096);
        scratch.set(bytes.subarray(position, position + length));
        return scratch.subarray(0, length);
    });
    const storage = backing(), signal = new AbortController().signal;
    const image = await decodeImageToStorage(input, storage, signal, { format: "djvu" });
    expect(Buffer.from(await storage.read(image.position, 36))).toEqual(rgba);
    expect(input.read.mock.calls.every(([position]) => position < 4096 || position >= 65536)).toBe(true);
    input.read.mockImplementation(async (position, length) => bytes.subarray(position, position + length - 1));
    await expect(decodeImageToStorage(input, backing(), signal)).rejects.toThrow("Truncated");
});
