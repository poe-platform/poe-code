import { readFileSync } from "node:fs";
import { expect, it, vi } from "vitest";
import { decodeMiffImage, readMiffHeader } from "./miff-input.js";
import { decodeMiffToStorage, readMiffFromSource } from "./miff-input-storage.js";

// Native ImageMagick conversion of ExifTool's t/images/RIFF.webp at
// 3d7a0538324e9b04aa8930201b007009491321d2 (EXIF + XMP, transparent black).
const native = new Uint8Array(readFileSync(new URL("../fixtures/miff/exif-xmp.miff", import.meta.url)));
const start = native.indexOf(26) + 1;
const exif = native.slice(start + 4 + 6, start + 4 + 104);
const xmp = native.slice(start + 4 + 104 + 4, -4);

function fixture(profiles: readonly (readonly [string, Uint8Array])[], fields = "", raster = [0, 0, 0, 0]) {
    const header = new TextEncoder().encode(`id=ImageMagick class=DirectClass columns=1 rows=1 depth=8 matte=True\n${fields}\n${profiles.map(([name]) => `profile=${name}`).join("\n")}\n:\x1a`);
    return new Uint8Array([...header, ...profiles.flatMap(([, bytes]) => {
        const length = new Uint8Array(4);
        new DataView(length.buffer).setUint32(0, bytes.length);
        return [...length, ...bytes];
    }), ...raster]);
}

it.each([
    { name: "native EXIF + XMP", bytes: native, expected: { exif, xmp } },
    { name: "EXIF only", bytes: fixture([["exif", exif]]), expected: { exif, xmp: undefined } },
    { name: "XMP only", bytes: fixture([["xmp", xmp]]), expected: { exif: undefined, xmp } },
    { name: "no profiles", bytes: fixture([]), expected: { exif: undefined, xmp: undefined } }
])("reads $name before pixels in buffered and source-backed paths", async ({ bytes, expected }) => {
    const source = { size: bytes.length, read: async (offset: number, length: number) => bytes.subarray(offset, offset + length) };
    const signal = new AbortController().signal;
    const image = decodeMiffImage(bytes);
    expect(image.data).toEqual(new Uint8Array(4));
    expect(image.exif).toEqual(expected.exif);
    expect(image.xmp).toEqual(expected.xmp);
    expect(await readMiffFromSource(source, signal)).toEqual(readMiffHeader(bytes));
    const backing = new Uint8Array(4);
    const storage = { allocate: vi.fn(() => 0), read: vi.fn(), write: vi.fn(async (offset: number, data: Uint8Array) => { backing.set(data, offset); }) };
    const stored = await decodeMiffToStorage(source, storage, signal);
    expect(stored.exif).toEqual(expected.exif);
    expect(stored.xmp).toEqual(expected.xmp);
    expect(backing).toEqual(new Uint8Array(4));
});

it("retains ICC, IPTC and Photoshop alongside EXIF and XMP", async () => {
    const icc = Uint8Array.of(1, 2, 3), iptc = Uint8Array.of(28, 2, 5, 0, 1, 65);
    const photoshop = Uint8Array.of(56, 66, 73, 77, 4, 4, 0, 0, 0, 0, 0, 6, ...iptc);
    const bytes = fixture([["8bim", photoshop], ["exif", exif], ["icc", icc], ["iptc", iptc], ["xmp", xmp]]);
    const expected = { icc, iptc, photoshop, exif, xmp };
    expect(decodeMiffImage(bytes)).toMatchObject(expected);
    const source = { size: bytes.length, read: async (offset: number, length: number) => bytes.subarray(offset, offset + length) };
    const storage = { allocate: vi.fn(() => 0), read: vi.fn(), write: vi.fn() };
    expect(await decodeMiffToStorage(source, storage, new AbortController().signal)).toMatchObject(expected);
});

it("owns paged profiles and keeps palette and subsequent frame offsets correct", async () => {
    const large = new Uint8Array(17001).fill(123);
    const bytes = new Uint8Array([...fixture([["unknown", large], ["xmp", large], ["exif", exif]], "class=PseudoClass colors=1", [18, 52, 86, 0, 255]), ...native]);
    const borrowed = new Uint8Array(8192);
    const source = { size: bytes.length, async read(offset: number, length: number) {
        expect(length).toBeLessThanOrEqual(8192);
        borrowed.fill(0); borrowed.set(bytes.subarray(offset, offset + length));
        return borrowed.subarray(0, length);
    } };
    const header = await readMiffFromSource(source, new AbortController().signal);
    borrowed.fill(0);
    expect(header.metadata).toMatchObject({ pages: 2, xmp: large, exif });
    expect(decodeMiffImage(bytes).data).toEqual(Uint8Array.of(18, 52, 86, 255));
    expect(decodeMiffImage(bytes, { page: 1 })).toMatchObject({ exif, xmp, data: new Uint8Array(4) });
});

it.each([0, 1, 3, 4, 40])("rejects truncated profile blocks before allocating pixels (%s bytes)", async length => {
    const bytes = native.slice(0, start + length);
    expect(() => readMiffHeader(bytes)).toThrow("Truncated MIFF profile");
    const storage = { allocate: vi.fn(), read: vi.fn(), write: vi.fn() };
    const source = { size: bytes.length, read: async (offset: number, length: number) => bytes.subarray(offset, offset + length) };
    await expect(decodeMiffToStorage(source, storage, new AbortController().signal)).rejects.toThrow("Truncated MIFF profile");
    expect(storage.allocate).not.toHaveBeenCalled();
    expect(storage.write).not.toHaveBeenCalled();
});

it("rejects overflowing profile sizes and short source reads", async () => {
    const bytes = native.slice();
    new DataView(bytes.buffer).setUint32(start, 0xffffffff);
    expect(() => readMiffHeader(bytes)).toThrow("Truncated MIFF profile");
    const source = { size: native.length, read: async (offset: number, length: number) => native.subarray(offset, offset + length - Number(offset === start + 4)) };
    await expect(readMiffFromSource(source, new AbortController().signal)).rejects.toThrow("Truncated MIFF profile");
});
