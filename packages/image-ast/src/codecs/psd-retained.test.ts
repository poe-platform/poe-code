import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { expect, it, onTestFinished, vi } from "vitest";
import { createPsdReader, readPsdHeader, readPsdFromSource } from "./psd-input.js";
import { encodePsdImage } from "./psd-output.js";
import type { RgbaImage } from "../ast.js";
import fixtures from "./psd-input-fixtures.json" with { type: "json" };

function backing(controller = new AbortController()) {
    const fs = createMemoryFuseFileSystem(), signal = controller.signal;
    const storage = new PagedStorage({ fs, cwd: "/", env: {}, signal }, 1);
    onTestFinished(async () => { await storage.close(); await fs.destroy(); });
    return { fs, signal, storage };
}

function document(format: "psd" | "psb", depth: 8 | 16, gray: boolean) {
    const layers: RgbaImage[] = Array.from({ length: 299 }, (_, page) => {
        const width = 1 + page % 3, height = 1 + page % 2, hasAlpha = page % 2 === 0;
        return { format: "raw", depth: depth === 16 ? "ushort" : "uchar", density: 72, width, height, hasAlpha, channels: gray ? hasAlpha ? 2 : 1 : hasAlpha ? 4 : 3,
            space: gray ? "b-w" : "srgb", bitsPerSample: depth, data: new Uint8Array(width * height * 4).fill(255),
            virtualCanvas: { width: 4, height: 4, x: page % 4 - 2, y: page % 3 - 1 } };
    });
    return Buffer.from(encodePsdImage({ ...layers[1]!, width: 4, height: 4, data: new Uint8Array(64).fill(255),
        resolution: { x: 36, y: 72, unit: "inch" }, psdLayers: layers }, format));
}

it.each([
    ["psd", 8, false], ["psd", 16, false], ["psb", 8, false], ["psb", 16, false], ["psd", 16, true], ["psb", 16, true]
] as const)("retains exact %s/%i/gray=%s headers in spillable storage without reading raster data", async (format, depth, gray) => {
    const bytes = document(format, depth, gray), { fs, signal, storage } = backing();
    const spill = vi.spyOn(fs, "createAnonymous");
    const borrowed = new Uint8Array(4096);
    const source = { size: bytes.length, read: vi.fn(async (offset: number, length: number) => {
        borrowed.fill(0); borrowed.set(bytes.subarray(offset, offset + length)); return borrowed.subarray(0, length);
    }) };
    const reader = (await createPsdReader(source, storage, signal))!;
    const calls = source.read.mock.calls.length;
    const rasterStart = readPsdHeader(bytes, { page: 1 }).frame.channels[0]!.offset;
    expect(source.read.mock.calls.every(([offset, length]) => offset + length <= rasterStart)).toBe(true);
    expect(spill).toHaveBeenCalledOnce();
    for (let page = 299; page >= 0; page--) expect(await reader({ page })).toEqual(readPsdHeader(bytes, { page }));
    expect(source.read).toHaveBeenCalledTimes(calls);
    // Concurrent requests must consume borrowed storage ranges before the next read.
    expect(await Promise.all([reader({ page: 299 }), reader({ page: 1 }), reader({ page: 299 })]))
        .toEqual([299, 1, 299].map(page => readPsdHeader(bytes, { page })));
    const release = vi.spyOn(fs, "release");
    await storage.close();
    expect(release).toHaveBeenCalledOnce();
});

it.each(["rle", "alpha"] as const)("preserves native %s headers and selected-frame limits", async name => {
    const bytes = Buffer.from(fixtures[name].psd, "base64"), { signal, storage } = backing();
    const source = { size: bytes.length, async read(offset: number, length: number) { return bytes.subarray(offset, offset + length); } };
    const reader = (await createPsdReader(source, storage, signal))!;
    for (const page of [0, 1, 0]) expect(await reader({ page })).toEqual(await readPsdFromSource(source, signal, { page }));
    await expect(reader({ page: 1, limitInputPixels: 1 })).rejects.toThrow("pixel limit");
    expect(await reader({ page: 1, limitInputPixels: false })).toEqual(readPsdHeader(bytes, { page: 1 }));
    for (const page of [-1, 2, 0.5, NaN]) await expect(reader({ page })).rejects.toThrow("PSD page out of range");
});

it("checks only the selected layer's pixel limit on every read", async () => {
    const bytes = document("psd", 8, false), { signal, storage } = backing();
    const reader = (await createPsdReader({ size: bytes.length, async read(offset, length) { return bytes.subarray(offset, offset + length); } }, storage, signal))!;
    expect((await reader({ page: 1, limitInputPixels: 1 })).metadata).toMatchObject({ width: 1, height: 1, hasAlpha: true });
    await expect(reader({ page: 0, limitInputPixels: 1 })).rejects.toThrow("pixel limit");
    await expect(reader({ page: 2, limitInputPixels: 1 })).rejects.toThrow("pixel limit");
    expect((await reader({ page: 2, limitInputPixels: 4 })).metadata.hasAlpha).toBe(false);
});

it.each(["psd", "psb"] as const)("rejects late malformed %s layers before returning any reader", async format => {
    const original = document(format, 16, false), lengthBytes = format === "psb" ? 8 : 4;
    // The last layer starts after the resolution resource and 298 variable records.
    let last = 62 + lengthBytes * 2 + 2;
    for (let page = 0; page < 298; page++) last += 46 + (page % 2 === 0 ? 4 : 3) * (2 + lengthBytes);
    for (const fault of ["dimensions", "channel", "extra", "table", "short"]) {
        const bytes = Buffer.from(original), { signal, storage } = backing();
        if (fault === "dimensions") bytes.writeInt32BE(bytes.readInt32BE(last), last + 8);
        if (fault === "channel") {
            if (lengthBytes === 8) bytes.writeBigUint64BE(BigInt(bytes.length), last + 20);
            else bytes.writeUInt32BE(bytes.length, last + 20);
        }
        if (fault === "extra") bytes.writeUInt32BE(bytes.length, last + 18 + 4 * (2 + lengthBytes) + 12);
        const source = { size: fault === "table" ? last + 19 : bytes.length, async read(offset: number, length: number) {
            return bytes.subarray(offset, offset + length - (fault === "short" && offset >= last ? 1 : 0));
        } };
        await expect(createPsdReader(source, storage, signal)).rejects.toThrow(/PSD/);
    }
});

it.each(["before", "scan", "after"])("honors cancellation %s the structural scan", async phase => {
    const bytes = document("psb", 8, false), controller = new AbortController(), { signal, storage } = backing(controller), reason = new Error("cancel PSD");
    const source = { size: bytes.length, read: vi.fn(async (offset: number, length: number) => {
        if (phase === "scan" && offset > 4096) controller.abort(reason);
        return bytes.subarray(offset, offset + length);
    }) };
    if (phase === "before") controller.abort(reason);
    if (phase === "after") {
        const reader = (await createPsdReader(source, storage, signal))!;
        controller.abort(reason);
        await expect(reader({ page: 1 })).rejects.toBe(reason);
    } else await expect(createPsdReader(source, storage, signal)).rejects.toBe(reason);
    if (phase === "before") expect(source.read).not.toHaveBeenCalled();
});
