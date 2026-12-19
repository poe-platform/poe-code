import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import * as compression from "@poe-code/compression";
import { expect, it, vi } from "vitest";
import { decodePsdImage, decodePsdToStorage, readPsdFromSource, readPsdHeader } from "./psd-input.js";
import { encodePsdImage } from "./psd-output.js";
import type { RgbaImage } from "../ast.js";
import reference from "./fixtures/psd-zip/reference.json";

vi.mock("@poe-code/compression", { spy: true });

for (const format of ["psd", "psb"] as const) {
    const bytes = readFileSync(new URL(`./fixtures/psd-zip/input.${format}`, import.meta.url));
    it.each([0, 1])(`decodes ${format} RLE composite and ZIP RGBA layer %i against independent pixels`, async page => {
        const expected = reference.cases[format][page]!;
        const image = decodePsdImage(bytes, { page });
        if (page) expect(createHash("sha256").update(image.data).digest("hex")).toBe(expected.sha256);
        for (const { index, rgba } of expected.samples) for (const [channel, value] of rgba.entries()) expect(Math.abs(image.data[index * 4 + channel]! - value)).toBeLessThanOrEqual(page ? 0 : 1);
        const backing = new Uint8Array(64 * 64 * 4), borrowed = new Uint8Array(4096);
        let allocated = 0;
        const source = { size: bytes.length, read: vi.fn(async (offset: number, length: number) => {
            expect(length).toBeLessThanOrEqual(borrowed.length);
            borrowed.fill(0); borrowed.set(bytes.subarray(offset, offset + length));
            return borrowed.subarray(0, length);
        }) };
        const storage = { allocate(length: number) { const position = allocated; allocated += length; return position; },
            async read(offset: number, length: number) { return backing.subarray(offset, offset + length); },
            async write(offset: number, data: Uint8Array) { backing.set(data, offset); } };
        const stored = await decodePsdToStorage(source, storage, new AbortController().signal, { page });
        expect(stored).toMatchObject({ width: 64, height: 64, pages: 2, hasAlpha: true });
        expect(backing).toEqual(image.data);
        expect(allocated).toBe(backing.length);
    });

    it(`reads ${format} metadata without touching ZIP streams or allocating raster storage`, async () => {
        const source = { size: bytes.length, read: vi.fn(async (offset: number, length: number) => bytes.subarray(offset, offset + length)) };
        expect((await readPsdFromSource(source, new AbortController().signal, { page: 1 })).metadata)
            .toMatchObject({ width: 64, height: 64, hasAlpha: true, pages: 2 });
        const first = readPsdHeader(bytes, { page: 1 }).frame.channels[0]!.offset;
        expect(source.read.mock.calls.every(([offset, length]) => offset + length <= first)).toBe(true);
    });
}

it.each(["short", "long", "checksum", "trailer"])("rejects a ZIP channel with %s data", async fault => {
    const bytes = readFileSync(new URL("./fixtures/psd-zip/input.psd", import.meta.url));
    const channel = readPsdHeader(bytes, { page: 1 }).frame.channels[0]!;
    if (fault === "short" || fault === "long") {
        // Change the layer height while retaining the exact compressed channel extent.
        bytes.writeInt32BE(fault === "short" ? 65 : 63, 34 + bytes.readUInt32BE(30) + 18);
    } else if (fault === "checksum") bytes[channel.offset + channel.length - 1]! ^= 1;
    else bytes[channel.offset + 2] = 0;
    expect(() => decodePsdImage(bytes, { page: 1 })).toThrow();
    const storage = { allocate: () => 0, read: vi.fn(), write: vi.fn() };
    await expect(decodePsdToStorage({ size: bytes.length, async read(offset, length) { return bytes.subarray(offset, offset + length); } }, storage, new AbortController().signal, { page: 1 })).rejects.toThrow();
});

it("admits output storage before reading ZIP data", async () => {
    const bytes = readFileSync(new URL("./fixtures/psd-zip/input.psd", import.meta.url));
    const first = readPsdHeader(bytes, { page: 1 }).frame.channels[0]!.offset;
    const source = { size: bytes.length, read: vi.fn(async (offset: number, length: number) => bytes.subarray(offset, offset + length)) };
    const storage = { allocate() { throw new Error("storage quota"); }, read: vi.fn(), write: vi.fn() };
    await expect(decodePsdToStorage(source, storage, new AbortController().signal, { page: 1 })).rejects.toThrow("storage quota");
    expect(source.read.mock.calls.every(([offset, length]) => offset + length <= first)).toBe(true);
    expect(storage.write).not.toHaveBeenCalled();
});

it.each(["read", "write"])("honors cancellation during ZIP %s and closes all active decoders", async phase => {
    const { createByteCodec: create } = await vi.importActual<typeof compression>("@poe-code/compression");
    const closed: ReturnType<typeof vi.spyOn>[] = [];
    const factory = vi.spyOn(compression, "createByteCodec").mockImplementation(options => {
        const decoder = create(options); closed.push(vi.spyOn(decoder, "close")); return decoder;
    });
    const bytes = readFileSync(new URL("./fixtures/psd-zip/input.psd", import.meta.url));
    const controller = new AbortController(), reason = new Error("cancel ZIP");
    const first = readPsdHeader(bytes, { page: 1 }).frame.channels[0]!.offset;
    const source = { size: bytes.length, async read(offset: number, length: number) {
        if (phase === "read" && offset === first + 2) controller.abort(reason);
        return bytes.subarray(offset, offset + length);
    } };
    const storage = { allocate: () => 0, read: vi.fn(), write: vi.fn(async () => { controller.abort(reason); }) };
    try {
        await expect(decodePsdToStorage(source, storage, controller.signal, { page: 1 })).rejects.toBe(reason);
        expect(closed).toHaveLength(phase === "read" ? 1 : 4);
        for (const close of closed) expect(close).toHaveBeenCalledOnce();
        expect(storage.write).toHaveBeenCalledTimes(phase === "read" ? 0 : 1);
    } finally { factory.mockRestore(); }
});

it.each([8, 16] as const)("decodes %i-bit ZIP rows across bounded input and output chunks", async depth => {
    const width = 5000, height = 3;
    const data = Uint8Array.from({ length: width * height * 4 }, (_, index) => (index * 71 + Math.floor(index / 17)) % 256);
    const data16 = depth === 16 ? Uint16Array.from(data, (value, index) => value * 257 + index % 13) : undefined;
    const image: RgbaImage = { width, height, data, ...(data16 ? { data16 } : {}), format: "raw", depth: depth === 16 ? "ushort" : "uchar", space: "srgb", channels: 4, hasAlpha: true, density: 72 };
    const bytes = encodePsdImage(image, "psb", "zip"), decoded = decodePsdImage(bytes, { page: 1 });
    if (data16) expect(decoded.data16).toEqual(data16);
    else expect(decoded.data).toEqual(data);
    const backing = new Uint8Array(width * height * (depth === 16 ? 12 : 4)), borrowed = new Uint8Array(4096);
    let end = 0;
    const source = { size: bytes.length, async read(offset: number, length: number) {
        expect(length).toBeLessThanOrEqual(4096);
        borrowed.fill(0); borrowed.set(bytes.subarray(offset, offset + length)); return borrowed.subarray(0, length);
    } };
    const storage = { allocate(length: number) { const start = end; end += length; return start; },
        async read(offset: number, length: number) { return backing.subarray(offset, offset + length); },
        async write(offset: number, bytes: Uint8Array) { backing.set(bytes, offset); } };
    const stored = await decodePsdToStorage(source, storage, new AbortController().signal, { page: 1 });
    expect(backing.subarray(0, data.length)).toEqual(decoded.data);
    if (data16) expect(new Uint16Array(backing.buffer, stored.storedData16!.position, stored.storedData16!.length)).toEqual(data16);
});
