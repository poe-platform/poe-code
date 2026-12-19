import { createHash } from "node:crypto";
import reference from "./fixtures/psd-groups/reference.json";
import { readFileSync } from "node:fs";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { expect, it, onTestFinished, vi } from "vitest";
import { createPsdReader, decodePsdImage, decodePsdToStorage, readPsdHeader } from "./psd-input.js";

const fixture = (name: string) => readFileSync(new URL(`./fixtures/psd-groups/${name}.psd`, import.meta.url));

for (const [name, sizes] of [
    ["psd-flat-control", [[32, 16, 0, 0], [32, 16, 0, 0]]],
    ["psd-group-control", [[32, 16, 0, 0], [32, 16, 0, 0]]],
    ["nested-linked-mask", [[192, 128, 0, 0], [192, 128, 0, 0], [64, 48, 15, 30], [64, 48, 112, 45]]]
] as const) {
    it(`reads only raster pages from ${name}, preserving stored composite pixels and channel alignment`, async () => {
        const bytes = fixture(name), signal = new AbortController().signal;
        const fs = createMemoryFuseFileSystem(), storage = new PagedStorage({ fs, cwd: "/", env: {}, signal }, 1);
        onTestFinished(async () => { await storage.close(); await fs.destroy(); });
        const borrowed = new Uint8Array(4096);
        const source = { size: bytes.length, read: vi.fn(async (offset: number, length: number) => {
            expect(length).toBeLessThanOrEqual(borrowed.length);
            borrowed.fill(0); borrowed.set(bytes.subarray(offset, offset + length)); return borrowed.subarray(0, length);
        }) };
        const reader = (await createPsdReader(source, storage, signal))!;
        const reads = source.read.mock.calls.length;
        for (let page = sizes.length - 1; page >= 0; page--) {
            const [width, height, x, y] = sizes[page]!;
            const header = await reader({ page });
            expect(header).toEqual(readPsdHeader(bytes, { page }));
            expect(header.metadata).toMatchObject({ width, height, pages: sizes.length, hasAlpha: page !== 0, virtualCanvas: { x, y } });
        }
        expect(source.read).toHaveBeenCalledTimes(reads);
        for (let page = 0; page < sizes.length; page++) {
            const decoded = decodePsdImage(bytes, { page });
            expect(createHash("sha256").update(decoded.data).digest("hex")).toBe(reference[name][page]!.sha256);
            const stored = await decodePsdToStorage(source, storage, signal, { page });
            for (let row = 0; row < decoded.height; row++) {
                const start = row * decoded.width * 4;
                expect(await storage.read(stored.position + start, decoded.width * 4, { signal })).toEqual(decoded.data.subarray(start, start + decoded.width * 4));
            }
            if (name !== "nested-linked-mask" && page === 1) expect(decoded.data).toEqual(decodePsdImage(fixture("psd-flat-control"), { page: 1 }).data);
        }
        await expect(reader({ page: sizes.length })).rejects.toThrow("PSD page out of range");
        await expect(reader({ page: 0, limitInputPixels: 1 })).rejects.toThrow("pixel limit");
        if (name === "nested-linked-mask") {
            expect((await reader({ page: 3, limitInputPixels: 3072 })).metadata.width).toBe(64);
            await expect(reader({ page: 0, limitInputPixels: 3072 })).rejects.toThrow("pixel limit");
        }
    });
}

it.each(["lsct", "lsdk"])("recognizes closed groups with the %s divider key", key => {
    const bytes = fixture("psd-group-control");
    const tag = bytes.lastIndexOf("lsct");
    bytes.write(key, tag, "ascii");
    bytes.writeUInt32BE(2, tag + 8);
    expect(readPsdHeader(bytes).metadata.pages).toBe(2);
    expect(decodePsdImage(bytes, { page: 1 }).data).toEqual(decodePsdImage(fixture("psd-flat-control"), { page: 1 }).data);
});

it.each([
    ["zero raster extent", 328, 0],
    ["negative raster extent", 332, -1],
    ["oversized raster extent", 332, 30001],
    ["negative group extent", 146, -1],
    ["oversized group extent", 150, 30001],
    ["extra data overrun", 192, 100000],
    ["mask data overrun", 196, 100000],
    ["blending ranges overrun", 200, 100000],
    ["tag data overrun", 268, 100000],
    ["short divider", 268, 2],
    ["ordinary zero-size layer", 272, 0],
    ["invalid divider", 272, 4],
    ["short structural channel", 158, 1],
    ["last structural channel overrun", 454, 1000]
] as const)("rejects %s even when only the composite is selected", async (_name, offset, value) => {
    const bytes = fixture("psd-group-control");
    bytes.writeInt32BE(value, offset);
    expect(() => readPsdHeader(bytes, { page: 0 })).toThrow(/PSD/);
    const storage = { allocate: vi.fn(() => 0), read: vi.fn(), write: vi.fn() };
    await expect(createPsdReader({ size: bytes.length, async read(offset, length) { return bytes.subarray(offset, offset + length); } }, storage, new AbortController().signal)).rejects.toThrow(/PSD/);
});

it("honors cancellation while reading group tags", async () => {
    const bytes = fixture("psd-group-control"), controller = new AbortController(), reason = new Error("cancel group scan");
    const storage = { allocate: vi.fn(() => 0), read: vi.fn(), write: vi.fn() };
    await expect(createPsdReader({ size: bytes.length, async read(offset, length) {
        if (offset === bytes.indexOf("lsct") + 8) controller.abort(reason);
        return bytes.subarray(offset, offset + length);
    } }, storage, controller.signal)).rejects.toBe(reason);
    expect(storage.allocate).not.toHaveBeenCalled();
});

it.each(["disabled", "inverted", "shifted"])("applies a %s layer mask within its own bounds", mode => {
    const bytes = fixture("nested-linked-mask"), original = decodePsdImage(bytes, { page: 2 });
    // The first Badge's 20-byte mask record follows its five channel descriptors.
    let record = 34 + bytes.readUInt32BE(30) + 10;
    for (let layer = 0; layer < 3; layer++) {
        const blend = record + 18 + bytes.readUInt16BE(record + 16) * 6;
        record = blend + 16 + bytes.readUInt32BE(blend + 12);
    }
    const mask = record + 18 + 5 * 6 + 16 + 4;
    if (mode === "disabled") bytes[mask + 17] = 2;
    if (mode === "inverted") bytes[mask + 17] = 4;
    if (mode === "shifted") {
        for (const offset of [0, 4, 8, 12]) bytes.writeInt32BE(bytes.readInt32BE(mask + offset) + 1, mask + offset);
    }
    const decoded = decodePsdImage(bytes, { page: 2 });
    for (let y = 0; y < decoded.height; y++) for (let x = 0; x < decoded.width; x++) {
        const pixel = (y * decoded.width + x) * 4;
        expect(decoded.data.subarray(pixel, pixel + 3)).toEqual(original.data.subarray(pixel, pixel + 3));
        const alpha = mode === "disabled" ? 255 : mode === "inverted" ? 255 - original.data[pixel + 3]!
            : x && y ? original.data[((y - 1) * decoded.width + x - 1) * 4 + 3] : 0;
        expect(decoded.data[pixel + 3]).toBe(alpha);
    }
});

it("cancels while reading a selected layer mask", async () => {
    const bytes = fixture("nested-linked-mask"), controller = new AbortController(), reason = new Error("cancel mask");
    const mask = readPsdHeader(bytes, { page: 2 }).frame.channels.find(channel => channel.id === -2)!;
    const storage = { allocate: () => 0, read: vi.fn(), write: vi.fn() };
    await expect(decodePsdToStorage({ size: bytes.length, async read(offset, length) {
        if (offset >= mask.offset && offset < mask.offset + mask.length) controller.abort(reason);
        return bytes.subarray(offset, offset + length);
    } }, storage, controller.signal, { page: 2 })).rejects.toBe(reason);
    expect(storage.write).not.toHaveBeenCalled();
});
