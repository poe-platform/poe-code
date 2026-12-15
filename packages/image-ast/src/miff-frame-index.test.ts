import { defaultRuntime } from "@poe-code/compression";
import { deflateSync } from "node:zlib";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { expect, it, onTestFinished, vi } from "vitest";
import { createMiffMetadataReader } from "./codecs/miff-metadata-storage.js";
import { readMiffHeader } from "./codecs/miff-input.js";
import type { ImageByteStorage } from "./codecs/png-storage.js";

function frame(page: number, compression = "None", fields = "", raster = Buffer.alloc((32 + page % 5) * (24 + page % 7) * 3, page % 256)) {
    let payload: Uint8Array = raster;
    if (compression === "Zip" || compression === "LZW") {
        const bytes = deflateSync(raster), prefix = Buffer.alloc(4);
        prefix.writeUInt32BE(bytes.length); payload = Buffer.concat([prefix, bytes]);
    } else if (compression === "RLE") {
        payload = Buffer.concat(Array.from({ length: Math.ceil(raster.length / 3 / 256) }, (_, run) =>
            Buffer.from([page % 256, page % 256, page % 256, Math.min(256, raster.length / 3 - run * 256) - 1])));
    }
    const profile = Buffer.from([0, 0, 0, 3, page % 256, 12, 45]);
    return Buffer.concat([Buffer.from(`id=ImageMagick version=1.0\nclass=DirectClass colors=0 matte=False\ncolumns=${32 + page % 5} rows=${24 + page % 7} depth=8 colorspace=sRGB compression=${compression}\ncomment={frame ${page}} delay=${page + 1} ticks-per-second=60 profile=icc\n${fields}\n:\x1a`), profile, payload]);
}
function source(bytes: Uint8Array) {
    const borrowed = new Uint8Array(8192);
    return { size: bytes.length, read: vi.fn(async (at: number, length: number) => {
        expect(length).toBeLessThanOrEqual(borrowed.length);
        borrowed.fill(0); borrowed.set(bytes.subarray(at, at + length));
        return borrowed.subarray(0, Math.min(length, bytes.length - at));
    }) };
}
function backing() {
    const bytes = new Uint8Array(1024 * 1024); let end = 0;
    return { allocate(length: number) { const at = end; end += length; return at; },
        read: vi.fn(async (at: number, length: number) => bytes.subarray(at, at + length)),
        write: vi.fn(async (at: number, chunk: Uint8Array) => { bytes.set(chunk, at); }) } satisfies ImageByteStorage;
}

it.each(["None", "RLE", "Zip", "LZW"])("preserves complete %s metadata, profiles and exact delays for arbitrary selectors", async compression => {
    const bytes = Buffer.concat(Array.from({ length: 4 }, (_, page) => frame(page, compression))), before = Buffer.from(bytes);
    const input = source(bytes), signal = new AbortController().signal;
    const read = (await createMiffMetadataReader(input, backing(), signal))!;
    const admitted = input.read.mock.calls.length;
    for (const page of [0, 3, 3, 2, 1, 0]) {
        const { storedDelay, ...metadata } = await read({ page });
        const delay = await Promise.all(Array.from({ length: storedDelay!.length }, (_, i) => storedDelay!.at(i)));
        expect({ ...metadata, delay }).toEqual(readMiffHeader(bytes, page).metadata);
        expect(metadata).toMatchObject({ width: 32 + page, height: 24 + page, icc: Uint8Array.of(page, 12, 45), properties: { comment: `frame ${page}` } });
    }
    // Selected headers never traverse/decompress the other frames again.
    expect(input.read.mock.calls.length - admitted).toBeLessThanOrEqual(12);
    await expect(read({ page: -1 })).rejects.toThrow("out of range");
    await expect(read({ page: 4 })).rejects.toThrow("out of range");
    await expect(read({ page: 0.5 })).rejects.toThrow("out of range");
    await expect(read({ limitInputPixels: 1 })).rejects.toThrow("pixel limit");
    expect(bytes).toEqual(before);
});

it("retains palette, deep, CMYK and meta-channel metadata without storing pixel planes", async () => {
    const bytes = Buffer.concat([
        frame(0, "None", "columns=1 rows=1 class=PseudoClass colors=2", Buffer.from([255, 0, 0, 0, 0, 255, 1])),
        frame(1, "None", "columns=1 rows=1 depth=16 colorspace=CMYK number-meta-channels=2 number-channels=6", Buffer.alloc(12)),
        frame(2, "None", "columns=1 rows=1 depth=32 quantum:format=floating-point", Buffer.alloc(12))
    ]), storage = backing();
    const read = (await createMiffMetadataReader(source(bytes), storage, new AbortController().signal))!;
    for (const page of [2, 1, 0, 1]) {
        const { storedDelay, ...metadata } = await read({ page });
        expect({ ...metadata, delay: await Promise.all([0, 1, 2].map(i => storedDelay!.at(i))) })
            .toEqual(readMiffHeader(bytes, page).metadata);
    }
    expect(storage.write.mock.calls.reduce((sum, [, bytes]) => sum + bytes.length, 0)).toBe(3 * 16);
});

it.each([1, 10, 100, 200])("reads %i uncompressed headers across source windows with linear traffic", async count => {
    const bytes = Buffer.concat(Array.from({ length: count }, (_, page) => frame(page))), input = source(bytes);
    const read = (await createMiffMetadataReader(input, backing(), new AbortController().signal))!;
    for (let page = 0; page < count; page++) expect(await read({ page })).toMatchObject({ width: 32 + page % 5, height: 24 + page % 7 });
    expect(input.read.mock.calls.length).toBeLessThanOrEqual(Math.ceil(bytes.length / 4096) * 4 + 4);
    expect(input.read.mock.calls.reduce((sum, [, length]) => sum + length, 0)).toBeLessThanOrEqual(bytes.length * 4 + 8192);
});

it.each(["None", "RLE", "Zip", "LZW"])("rejects a truncated later %s frame before exposing any metadata", async compression => {
    const later = frame(1, compression), bytes = Buffer.concat([frame(0), later.subarray(0, later.length - 2)]);
    await expect(createMiffMetadataReader(source(bytes), backing(), new AbortController().signal)).rejects.toThrow();
});

it.each(["header", "profile", "run", "packet"])("rejects malformed later MIFF %s without exposing an index", async fault => {
    let later = frame(1, fault === "run" ? "RLE" : fault === "packet" ? "Zip" : "None");
    const start = later.indexOf(Buffer.from([58, 26])) + 2;
    if (fault === "header") later = later.subarray(0, start - 2);
    if (fault === "profile") later.writeUInt32BE(0xffffffff, start);
    if (fault === "run") later[later.length - 1] = 255;
    if (fault === "packet") later.writeUInt32BE(0xffffffff, start + 7);
    await expect(createMiffMetadataReader(source(Buffer.concat([frame(0), later])), backing(), new AbortController().signal)).rejects.toThrow();
});

it.each(["scan", "write", "index", "frame", "delay"])("honors cancellation during MIFF %s access", async phase => {
    const input = source(frame(0)), storage = backing(), controller = new AbortController(), reason = new Error("cancel MIFF");
    let cancel = phase === "scan";
    const originalRead = input.read.getMockImplementation()!, originalWrite = storage.write.getMockImplementation()!, originalStorageRead = storage.read.getMockImplementation()!;
    input.read.mockImplementation(async (...args) => { const bytes = await originalRead(...args); if (cancel) controller.abort(reason); return bytes; });
    storage.write.mockImplementation(async (...args) => { await originalWrite(...args); if (phase === "write") controller.abort(reason); });
    if (phase === "scan" || phase === "write") {
        await expect(createMiffMetadataReader(input, storage, controller.signal)).rejects.toBe(reason);
        return;
    }
    const read = (await createMiffMetadataReader(input, storage, controller.signal))!;
    cancel = phase === "frame";
    if (phase === "index") storage.read.mockImplementation(async (...args) => { const bytes = await originalStorageRead(...args); controller.abort(reason); return bytes; });
    if (phase === "delay") {
        const metadata = await read();
        const child = new AbortController(); child.abort(reason);
        await expect(metadata.storedDelay!.at(0, { signal: child.signal })).rejects.toBe(reason);
        controller.abort(reason);
        await expect(metadata.storedDelay!.at(0)).rejects.toBe(reason);
    } else await expect(read()).rejects.toBe(reason);
});

it("spills a large MIFF index, reads it in arbitrary order, and releases its backing", async () => {
    const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
    onTestFinished(() => fs.destroy());
    const storage = new PagedStorage({ fs, cwd: "/", env: {}, signal }, 1);
    const created = vi.spyOn(fs, "createAnonymous"), released = vi.spyOn(fs, "release");
    const bytes = Buffer.concat(Array.from({ length: 4200 }, (_, page) => frame(page, "None", "columns=1 rows=1", Buffer.alloc(3))));
    try {
        const read = (await createMiffMetadataReader(source(bytes), storage, signal))!;
        for (const page of [4199, 0, 4095, 1, 4096]) {
            const metadata = await read({ page });
            expect(metadata).toMatchObject({ pages: 4200, properties: { comment: `frame ${page}` } });
            expect(await metadata.storedDelay!.at(page)).toBe((page + 1) * 1000 / 60);
        }
        expect(created).toHaveBeenCalledOnce();
    } finally { await storage.close(); }
    expect(released).toHaveBeenCalledOnce();
});

it("keeps large per-frame profiles in the source instead of the retained index", async () => {
    const parts = [0, 1].map(page => {
        const bytes = frame(page), start = bytes.indexOf(Buffer.from([58, 26])) + 2;
        const profile = Buffer.alloc(65539, page + 1), size = Buffer.alloc(4); size.writeUInt32BE(profile.length);
        return Buffer.concat([bytes.subarray(0, start), size, profile, bytes.subarray(start + 7)]);
    });
    const bytes = Buffer.concat(parts), storage = backing(), read = (await createMiffMetadataReader(source(bytes), storage, new AbortController().signal))!;
    for (const page of [1, 0, 1]) expect((await read({ page })).icc).toEqual(new Uint8Array(65539).fill(page + 1));
    expect(storage.write.mock.calls.reduce((sum, [, bytes]) => sum + bytes.length, 0)).toBe(32);
});

it.each(["cancel", "malformed"])("releases spilled MIFF backing after a later %s failure", async fault => {
    const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error("cancel spilled MIFF");
    onTestFinished(() => fs.destroy());
    const storage = new PagedStorage({ fs, cwd: "/", env: {}, signal: controller.signal }, 1);
    const created = vi.spyOn(fs, "createAnonymous"), released = vi.spyOn(fs, "release");
    const frames = Array.from({ length: 1100 }, (_, page) => frame(page, "None", "columns=1 rows=1", Buffer.alloc(3)));
    if (fault === "malformed") frames.push(Buffer.from("id=ImageMagick"));
    const bytes = Buffer.concat(frames), input = source(bytes), original = input.read.getMockImplementation()!;
    input.read.mockImplementation(async (at, length) => {
        const bytes = await original(at, length);
        if (fault === "cancel" && at >= input.size - 4096) controller.abort(reason);
        return bytes;
    });
    try {
        const promise = createMiffMetadataReader(input, storage, controller.signal);
        if (fault === "cancel") await expect(promise).rejects.toBe(reason);
        else await expect(promise).rejects.toThrow("Truncated MIFF header");
        expect(created).toHaveBeenCalledOnce();
    } finally { await storage.close(); }
    expect(released).toHaveBeenCalledOnce();
});


it("yields cooperatively while reading large MIFF profiles", async () => {
    const bytes = frame(0), start = bytes.indexOf(Buffer.from([58, 26])) + 2;
    const profile = Buffer.alloc(32768), size = Buffer.alloc(4); size.writeUInt32BE(profile.length);
    const input = source(Buffer.concat([bytes.subarray(0, start), size, profile, bytes.subarray(start + 7)]));
    const controller = new AbortController(), reason = new Error("cancel profile work");
    const turn = vi.spyOn(defaultRuntime, "yieldTurn").mockImplementation(async () => { controller.abort(reason); throw reason; });
    try { await expect(createMiffMetadataReader(input, backing(), controller.signal)).rejects.toBe(reason); }
    finally { turn.mockRestore(); }
});
