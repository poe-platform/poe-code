import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { expect, it, onTestFinished, vi } from "vitest";
import { createTxtMetadataReader } from "./codecs/txt-metadata-storage.js";
import { readTxtImage } from "./codecs/txt.js";
import type { ImageByteStorage } from "./codecs/png-storage.js";

function readImageMetadata(bytes: Uint8Array, options?: { page: number }) {
    const { data: ignoredData, ...metadata } = readTxtImage(bytes, options, true);
    return metadata;
}

function input(bytes: Uint8Array) {
    const borrowed = new Uint8Array(4096);
    return { size: bytes.length, read: vi.fn(async (at: number, length: number) => {
        expect(length).toBeLessThanOrEqual(4096);
        borrowed.fill(0); borrowed.set(bytes.subarray(at, at + length));
        return borrowed.subarray(0, Math.min(length, bytes.length - at));
    }) };
}
function backing() {
    const bytes = new Uint8Array(65536); let end = 8;
    return { allocate(length: number) { const at = end; end += length; return at; },
        read: vi.fn(async (at: number, length: number) => bytes.subarray(at, at + length)),
        write: vi.fn(async (at: number, chunk: Uint8Array) => { bytes.set(chunk, at); }) } satisfies ImageByteStorage;
}
const frames = [
    "# ImageMagick pixel enumeration: 1,1,255,srgb\n0,0: (10,20,30)\n",
    "# ImageMagick pixel enumeration: 2,1,65535,graya\n0,0: (60000,12345)\n1,0: (1,65535)\n",
    "# ImageMagick pixel enumeration: 1,1,2,4294967295,cmyka\n0,0: (1,2,3,4,5,6,7)\n",
    "# ImageMagick pixel enumeration: 1,1,255,lineargray\n0,0: (100)\n",
    "# ImageMagick pixel enumeration: 1,1,255,RGB\n0,0: (10,20,30)\n",
    "# ImageMagick pixel enumeration: 1,1,255,HSL\n0,0: (10,20,30)\n"
];

it("preserves complete TXT metadata across concurrent, repeated and reversed page reads", async () => {
    const bytes = Buffer.from(frames.join("")), source = input(bytes), storage = backing();
    const read = (await createTxtMetadataReader(source, storage, new AbortController().signal))!;
    expect(await read()).toEqual(readImageMetadata(bytes));
    const pages = [5, 0, 2, 1, 4, 3, 2, 0];
    expect(await Promise.all(pages.map(page => read({ page })))).toEqual(pages.map(page => readImageMetadata(bytes, { page })));
    expect(source.read).toHaveBeenCalledOnce();
    for (const page of [-1, 0.5, 6, NaN, Infinity]) await expect(read({ page })).rejects.toThrow("out of range");
    // Even page zero rejects a later frame larger than the caller's pixel limit.
    await expect(read({ page: 0, limitInputPixels: 1 })).rejects.toThrow("pixel limit");
    expect(await read({ page: 0, limitInputPixels: false })).toEqual(readImageMetadata(bytes));
    const changed = await read(); changed.width = 100;
    expect((await read()).width).toBe(1);
});

it("preserves single-frame TXT metadata and ignores other formats", async () => {
    const signal = new AbortController().signal, bytes = Buffer.from(frames[0]!);
    const read = (await createTxtMetadataReader(input(bytes), backing(), signal))!;
    expect(await read()).toEqual(readImageMetadata(bytes));
    expect(await createTxtMetadataReader(input(Buffer.from("P6\n1 1\n255\nabc")), backing(), signal)).toBeUndefined();
});

it.each([
    "# ImageMagick pixel enumeration: 1,1,255,srgb\n",
    "# ImageMagick pixel enumeration: 2,1,255,srgb\n0,0: (1,2,3)\n",
    "# ImageMagick pixel enumeration: 1,1,255,srgb\n1,0: (1,2,3)\n",
    "# ImageMagick pixel enumeration: 1,1,255,srgb\n0,0: (1,2,NaN)\n",
    "# ImageMagick pixel enumeration: 1,1,1,255,srgb\n0,0: (1,2,3)\n",
    "# ImageMagick pixel enumeration: 1,1,255,srgb\n0,0: (1,2,3)\n0,0: (4,5,6)\n"
])("rejects malformed or truncated records after otherwise valid frames: %j", async tail => {
    const bytes = Buffer.from(frames.join("") + tail);
    expect(() => readImageMetadata(bytes, { page: 0 })).toThrow();
    await expect(createTxtMetadataReader(input(bytes), backing(), new AbortController().signal)).rejects.toThrow();
});

it("spills TXT headers beyond bounded caches without retaining or rereading rasters", async () => {
    const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
    onTestFinished(() => fs.destroy());
    const storage = new PagedStorage({ fs, cwd: "/", env: {}, signal }, 1);
    const created = vi.spyOn(fs, "createAnonymous"), released = vi.spyOn(fs, "release");
    const bytes = Buffer.from(Array.from({ length: 4200 }, (_, page) => frames[page % frames.length]).join("")), source = input(bytes);
    try {
        const read = (await createTxtMetadataReader(source, storage, signal))!;
        for (const page of [4199, 0, 4095, 1, 4096]) {
            expect(await read({ page })).toEqual({ ...readImageMetadata(Buffer.from(frames[page % frames.length]!)), size: bytes.length, pages: 4200 });
        }
        expect(source.read.mock.calls.reduce((sum, [, length]) => sum + length, 0)).toBe(bytes.length);
        expect(created).toHaveBeenCalledOnce();
    } finally { await storage.close(); }
    expect(released).toHaveBeenCalledOnce();
});

it.each(["source", "write", "read", "cached"] as const)("honors cancellation during TXT %s access", async phase => {
    const controller = new AbortController(), reason = new Error("cancel TXT"), source = input(Buffer.from(frames.join(""))), storage = backing();
    if (phase === "source") {
        const original = source.read.getMockImplementation()!;
        source.read.mockImplementation(async (...args) => { const bytes = await original(...args); controller.abort(reason); return bytes; });
    } else if (phase === "write") {
        const original = storage.write.getMockImplementation()!;
        storage.write.mockImplementation(async (...args) => { await original(...args); controller.abort(reason); });
    }
    if (phase === "source" || phase === "write") {
        await expect(createTxtMetadataReader(source, storage, controller.signal)).rejects.toBe(reason);
    } else {
        const read = (await createTxtMetadataReader(source, storage, controller.signal))!;
        if (phase === "read") {
            const original = storage.read.getMockImplementation()!;
            storage.read.mockImplementation(async (...args) => { const bytes = await original(...args); controller.abort(reason); return bytes; });
        } else { await read(); controller.abort(reason); }
        await expect(read()).rejects.toBe(reason);
    }
});

it("rejects short source and index reads and propagates storage limits", async () => {
    const bytes = Buffer.from(frames[0]!), signal = new AbortController().signal;
    const source = input(bytes); source.read.mockResolvedValueOnce(new Uint8Array(2));
    await expect(createTxtMetadataReader(source, backing(), signal)).rejects.toThrow("Truncated TXT source");
    const storage = backing(), read = (await createTxtMetadataReader(input(bytes), storage, signal))!;
    storage.read.mockResolvedValueOnce(new Uint8Array(2));
    await expect(read()).rejects.toThrow("Truncated TXT index storage");
    storage.read.mockResolvedValueOnce(Uint8Array.of(4, 0, 0, 0)).mockResolvedValueOnce(new Uint8Array(2));
    await expect(read()).rejects.toThrow("Truncated TXT index storage");
    const reason = new Error("storage budget exceeded");
    storage.allocate = () => { throw reason; };
    await expect(createTxtMetadataReader(input(bytes), storage, signal)).rejects.toBe(reason);
});
