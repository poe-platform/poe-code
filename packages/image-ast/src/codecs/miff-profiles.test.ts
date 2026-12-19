import { expect, it, vi } from "vitest";
import type { RgbaImage } from "../ast.js";
import { encodeMiffFromStorage, encodeMiffImage } from "./miff.js";

const image: RgbaImage = { width: 1, height: 1, format: "miff", space: "srgb", channels: 3, depth: "uchar", density: 72, hasAlpha: false,
    data: Uint8Array.of(18, 52, 86, 255), pngPalette: { bytes: Uint8Array.of(18, 52, 86), depth: 8 }, pngIndices: Uint8Array.of(0),
    montage: { geometry: "1x1+0+0", directory: ["image.ppm"] } };

it.each([0, 8193, 131073])("writes %i-byte profiles between the montage directory and palette for every frame", async length => {
    const xmp = Uint8Array.from({ length }, (_, i) => i % 251);
    const profiles = { "8bim": Uint8Array.of(56, 66, 73, 77, 4, 4, 0, 0, 0, 0, 0, 0), exif: Uint8Array.of(69, 120, 105, 102, 0, 0, 73, 73, 42, 0), icc: xmp, iptc: Uint8Array.of(28, 2, 5, 0, 1, 65), xmp };
    const frame = { ...image, photoshop: profiles["8bim"], exif: profiles.exif.subarray(6), icc: profiles.icc, iptc: profiles.iptc, xmp };
    const storage = { allocate: vi.fn(), write: vi.fn(), read: vi.fn(async (offset: number) => offset === 4 ? Uint8Array.of(0) : frame.data) };
    const stored = { ...frame, position: 0, storedPngIndices: { position: 4, width: 1, height: 1 } };
    const chunks: Uint8Array[] = [];
    for await (const chunk of encodeMiffFromStorage({ ...stored, storedMiffPages: { length: 2, async at() { return stored; } } }, storage, new AbortController().signal)) {
        expect(chunk.length).toBeLessThanOrEqual(4096);
        chunks.push(chunk);
    }
    const bytes = Buffer.concat(chunks);
    expect(bytes.equals(Buffer.from(encodeMiffImage({ ...frame, miffPages: [frame, frame] })))).toBe(true);
    let offset = 0;
    for (let page = 0; page < 2; page++) {
        const end = bytes.indexOf(Buffer.from([12, 10, 58, 26]), offset) + 4;
        expect(bytes.subarray(offset, end).toString().split("\n").filter(line => line.startsWith("profile="))).toEqual(Object.keys(profiles).map(name => `profile=${name}`));
        expect(bytes.subarray(end, end + 11)).toEqual(Buffer.from("image.ppm\xff\0", "latin1"));
        offset = end + 11;
        for (const profile of Object.values(profiles)) {
            expect(bytes.readUInt32BE(offset)).toBe(profile.length);
            offset += 4;
            expect(bytes.subarray(offset, offset + profile.length).equals(profile)).toBe(true);
            offset += profile.length;
        }
        expect([...bytes.subarray(offset, offset + 4)]).toEqual([18, 52, 86, 0]);
        offset += 4;
    }
    expect(offset).toBe(bytes.length);
    // Yielded profile chunks own their bytes, as do the pixel chunks.
    xmp.fill(255);
    expect(bytes.equals(Buffer.concat(chunks))).toBe(true);
});

it("cancels during profile output before reading pixels", async () => {
    const controller = new AbortController(), reason = new Error("cancelled");
    const storage = { allocate: vi.fn(), write: vi.fn(), read: vi.fn() };
    const stream = encodeMiffFromStorage({ ...image, position: 0, icc: new Uint8Array(8193) }, storage, controller.signal);
    await stream.next(); // Header.
    await stream.next(); // Profile length.
    await stream.next(); // First bounded payload chunk.
    controller.abort(reason);
    await expect(stream.next()).rejects.toBe(reason);
    expect(storage.read).not.toHaveBeenCalled();
});
