import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { expect, it, onTestFinished, vi } from "vitest";
import { createFloatmapMetadataReader } from "./codecs/floatmap-metadata-storage.js";
import { readImageMetadata } from "./codecs/index.js";
import type { ImageByteStorage } from "./codecs/png-storage.js";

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

for (const format of ["pfm", "phm"] as const) {
    const magic = format === "pfm" ? "PF" : "PH", sampleBytes = format === "pfm" ? 4 : 2;
    const frames = [
        Buffer.concat([Buffer.from(`${format === "pfm" ? "Pf" : "Ph"}\n#gray\n2 1\n1.0\n`), Buffer.alloc(2 * sampleBytes)]),
        Buffer.concat([Buffer.from(`${magic}\n#${"large comment ".repeat(400)}\n1 2\n-2.0\n`), Buffer.alloc(6 * sampleBytes)]),
        Buffer.concat([Buffer.from(`${magic}\n#color\n1 1\n0.5\n`), Buffer.alloc(3 * sampleBytes)])
    ];

    it(`preserves ${format} metadata for repeated, reversed and concurrent page access`, async () => {
        const bytes = Buffer.concat(frames), before = Buffer.from(bytes), source = input(bytes), storage = backing();
        const read = (await createFloatmapMetadataReader(source, storage, new AbortController().signal))!;
        expect(await read()).toEqual(readImageMetadata(bytes));
        const pages = [2, 0, 1, 2, 1, 0];
        expect(await Promise.all(pages.map(page => read({ page })))).toEqual(pages.map(page => readImageMetadata(bytes, { page })));
        for (const page of [-1, 0.5, 3, NaN, Infinity]) await expect(read({ page })).rejects.toThrow("out of range");
        await expect(read({ page: 1, limitInputPixels: 1 })).rejects.toThrow("pixel limit");
        expect(await read({ page: 2, limitInputPixels: 1 })).toMatchObject({ width: 1, height: 1 });
        expect(bytes).toEqual(before);
        // Comments stay in the source; this small index needs no backing writes.
        expect(storage.write).not.toHaveBeenCalled();
    });

    it.each([`${magic}\n0 1\n1\n`, `${magic}\n1 1\n0\n`, `${magic}\n1 1\n1\n\x00`, `${magic}\n1`, "PX\n1 1\n1\n"])(`rejects malformed later ${format} header/raster %j`, async tail => {
        const bytes = Buffer.concat([frames[0]!, Buffer.from(tail)]);
        expect(() => readImageMetadata(bytes)).toThrow();
        await expect(createFloatmapMetadataReader(input(bytes), backing(), new AbortController().signal)).rejects.toThrow();
    });

    it(`preserves ${format} trailing-data behavior and rejects short source reads`, async () => {
        const bytes = Buffer.concat([frames[0]!, Buffer.from("ignored tail")]);
        const read = (await createFloatmapMetadataReader(input(bytes), backing(), new AbortController().signal))!;
        expect(await read()).toEqual(readImageMetadata(bytes));
        const short = input(bytes); short.read.mockResolvedValueOnce(new Uint8Array(2));
        await expect(createFloatmapMetadataReader(short, backing(), new AbortController().signal)).rejects.toThrow("Truncated");
    });

    it.each(["scan", "cached", "frame"])(`honors ${format} cancellation during %s access`, async phase => {
        const source = input(Buffer.concat(frames)), storage = backing(), controller = new AbortController(), reason = new Error("cancel floatmap");
        const original = source.read.getMockImplementation()!;
        let cancel = phase === "scan";
        source.read.mockImplementation(async (...args) => { const bytes = await original(...args); if (cancel) controller.abort(reason); return bytes; });
        if (phase === "scan") {
            await expect(createFloatmapMetadataReader(source, storage, controller.signal)).rejects.toBe(reason);
            return;
        }
        const read = (await createFloatmapMetadataReader(source, storage, controller.signal))!;
        if (phase === "cached") { await read({ page: 2 }); controller.abort(reason); }
        else cancel = true;
        await expect(read({ page: phase === "cached" ? 2 : 0 })).rejects.toBe(reason);
    });
}

it("spills a floatmap index beyond its bounded cache and closes the backing", async () => {
    const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
    onTestFinished(() => fs.destroy());
    const storage = new PagedStorage({ fs, cwd: "/", env: {}, signal }, 1);
    const created = vi.spyOn(fs, "createAnonymous"), released = vi.spyOn(fs, "release");
    const bytes = Buffer.concat(Array.from({ length: 4200 }, (_, page) => Buffer.concat([Buffer.from(`Pf\n#${page}\n1 1\n1\n`), Buffer.alloc(4)])));
    try {
        const read = (await createFloatmapMetadataReader(input(bytes), storage, signal))!;
        expect((await read()).pages).toBe(4200);
        for (const page of [4199, 0, 4095, 1, 4096]) expect(await read({ page })).toMatchObject({ properties: { comment: `${page}\n` } });
        expect(created).toHaveBeenCalledOnce();
    } finally { await storage.close(); }
    expect(released).toHaveBeenCalledOnce();
});

it("propagates index allocation limits and lets the owner close its storage", async () => {
    const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
    onTestFinished(() => fs.destroy());
    const reason = new Error("index budget exceeded");
    const storage = new PagedStorage({ fs, cwd: "/", env: {}, signal });
    vi.spyOn(storage, "allocate").mockImplementation(() => { throw reason; });
    const bytes = Buffer.concat(Array.from({ length: 4200 }, () => Buffer.concat([Buffer.from("Pf\n1 1\n1\n"), Buffer.alloc(4)])));
    try { await expect(createFloatmapMetadataReader(input(bytes), storage, signal)).rejects.toBe(reason); }
    finally { await storage.close(); }
    expect(storage.allocate).toHaveBeenCalled();
});

it.each(["write", "read"])("preserves cancellation during spilled index %s and closes storage", async phase => {
    const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error("cancel index");
    onTestFinished(() => fs.destroy());
    const storage = new PagedStorage({ fs, cwd: "/", env: {}, signal: controller.signal }, 1);
    const bytes = Buffer.concat(Array.from({ length: 4200 }, () => Buffer.concat([Buffer.from("Pf\n1 1\n1\n"), Buffer.alloc(4)])));
    try {
        if (phase === "write") {
            const write = storage.write.bind(storage);
            vi.spyOn(storage, "write").mockImplementation(async (...args) => { await write(...args); controller.abort(reason); });
            await expect(createFloatmapMetadataReader(input(bytes), storage, controller.signal)).rejects.toBe(reason);
        } else {
            const read = (await createFloatmapMetadataReader(input(bytes), storage, controller.signal))!;
            const readStorage = storage.read.bind(storage);
            vi.spyOn(storage, "read").mockImplementation(async (...args) => { const bytes = await readStorage(...args); controller.abort(reason); return bytes; });
            await expect(read({ page: 0 })).rejects.toBe(reason);
        }
    } finally { await storage.close(); }
});
