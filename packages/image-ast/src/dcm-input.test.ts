import { expect, it, vi } from "vitest";
import { decodeImage, detectImageFormat, readImageMetadata } from "./codecs/index.js";
import { decodeImageToStorage } from "./codecs/source-decode.js";
import { readImageMetadataFromSource } from "./codecs/metadata-source.js";

// Synthetic unsigned 16-bit MONOCHROME2, Explicit VR Little Endian. No patient data.
const bytes = Buffer.concat([Buffer.alloc(128), Buffer.from("4449434d0200100055491400312e322e3834302e31303030382e312e322e3100280002005553020001002800040043530c004d4f4e4f4348524f4d4532202800100055530200020028001100555302000200280000015553020010002800010155530200100028000201555302000f0028000301555302000000e07f10004f5700000800000000005555aaaaffff", "hex")]);
const signal = () => new AbortController().signal;
const source = (input: Uint8Array) => ({ size: input.length, async read(position: number, length: number) {
    expect(length).toBeLessThanOrEqual(4096);
    return input.subarray(position, position + length);
} });

it("detects the DICM marker before WBMP and retains full-precision grayscale", async () => {
    expect(detectImageFormat(bytes)).toBe("dcm");
    const image = decodeImage(bytes), metadata = readImageMetadata(bytes);
    expect(metadata).toMatchObject({ format: "dcm", width: 2, height: 2, channels: 1, depth: "ushort", hasAlpha: false });
    expect(Buffer.from(image.data).toString("hex")).toBe("000000ff555555ffaaaaaaffffffffff");
    expect([...image.data16!]).toEqual([0, 0, 0, 65535, 21845, 21845, 21845, 65535, 43690, 43690, 43690, 65535, 65535, 65535, 65535, 65535]);
    expect(await readImageMetadataFromSource(source(bytes), signal())).toEqual(metadata);
    const data = new Uint8Array(48);
    const stored = await decodeImageToStorage(source(bytes), {
        allocate(length) { expect(length).toBe(48); return 0; },
        async read(position, length) { return data.subarray(position, position + length); },
        async write(position, chunk) { data.set(chunk, position); }
    }, signal());
    expect(stored).toMatchObject({ ...metadata, position: 0, storedData16: { position: 16, length: 16 } });
    expect(data.subarray(0, 16)).toEqual(image.data);
    expect(new Uint16Array(data.buffer, 16)).toEqual(image.data16);
});

it.each([
    { name: "truncated pixel data", input: bytes.subarray(0, -1) },
    { name: "compressed syntax", input: Buffer.from(bytes.toString("hex").replace("312e322e3834302e31303030382e312e322e3100", "312e322e3834302e31303030382e312e322e3500"), "hex") },
    { name: "signed samples", input: Buffer.from(bytes.toString("hex").replace("28000301555302000000", "28000301555302000100"), "hex") },
    { name: "undefined-length pixel data", input: Buffer.from(bytes.toString("hex").replace("4f57000008000000", "4f570000ffffffff"), "hex") },
    { name: "missing pixel data", input: bytes.subarray(0, -20) }
])("rejects $name before allocating", async ({ input }) => {
    expect(() => decodeImage(input)).toThrow(/DCM/);
    const allocate = vi.fn(() => 0);
    await expect(decodeImageToStorage(source(input), { allocate, async read() { return new Uint8Array(); }, async write() {} }, signal())).rejects.toThrow(/DCM/);
    expect(allocate).not.toHaveBeenCalled();
});

it("checks pixel limits and cancellation before allocating", async () => {
    const allocate = vi.fn(() => 0), storage = { allocate, async read() { return new Uint8Array(); }, async write() {} };
    expect(() => decodeImage(bytes, { limitInputPixels: 3 })).toThrow("pixel limit");
    await expect(readImageMetadataFromSource(source(bytes), signal(), { limitInputPixels: 3 })).rejects.toThrow("pixel limit");
    await expect(decodeImageToStorage(source(bytes), storage, signal(), { limitInputPixels: 3 })).rejects.toThrow("pixel limit");
    await expect(decodeImageToStorage(source(bytes), storage, AbortSignal.abort(new Error("cancelled")))).rejects.toThrow("cancelled");
    expect(allocate).not.toHaveBeenCalled();
});

it("rejects short retained header reads and cancellation during header parsing", async () => {
    const allocate = vi.fn(() => 0), storage = { allocate, async read() { return new Uint8Array(); }, async write() {} };
    await expect(decodeImageToStorage({ size: bytes.length, async read(position, length) { return bytes.subarray(position, position + length - (length > 132 ? 1 : 0)); } }, storage, signal())).rejects.toThrow("Truncated DCM source");
    const controller = new AbortController();
    await expect(readImageMetadataFromSource({ size: bytes.length, async read(position, length) {
        if (length > 138) controller.abort(new Error("cancelled"));
        return bytes.subarray(position, position + length);
    } }, controller.signal)).rejects.toThrow("cancelled");
    expect(allocate).not.toHaveBeenCalled();
});
