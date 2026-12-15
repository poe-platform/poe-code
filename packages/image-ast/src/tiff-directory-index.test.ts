import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { expect, it, onTestFinished, vi } from "vitest";
import { createTiffMetadataReader } from "./codecs/tiff-metadata-storage.js";
import { readImageMetadataFromSource } from "./codecs/metadata-source.js";
import type { ImageByteStorage } from "./codecs/png-storage.js";

function fixture(count: number, big = false, little = true) {
    const countSize = big ? 8 : 2, entrySize = big ? 20 : 12, offsetSize = big ? 8 : 4;
    const header = big ? 16 : 8, stride = countSize + entrySize * 4 + offsetSize + 16;
    const bytes = new Uint8Array(header + count * stride), view = new DataView(bytes.buffer);
    const number = (at: number, size: number, value: number) => {
        if (size === 8) view.setBigUint64(at, BigInt(value), little);
        else if (size === 4) view.setUint32(at, value, little);
        else view.setUint16(at, value, little);
    };
    bytes.set(little ? [73, 73] : [77, 77]); number(2, 2, big ? 43 : 42);
    if (big) number(4, 2, 8);
    number(big ? 8 : 4, offsetSize, header);
    const links: number[] = [];
    for (let page = 0; page < count; page++) {
        // Reverse physical order to exercise directory links independently of offsets.
        const at = header + (page === 0 ? 0 : count - page) * stride;
        number(at, countSize, 4);
        const data = at + countSize + entrySize * 4 + offsetSize;
        const tags = [[256, 4, 1, 32 + page % 5], [257, 4, 1, 24 + page % 7], [262, 3, 1, 1], [34675, 7, 16, data]];
        tags.forEach(([tag, type, length, value], i) => {
            const p = at + countSize + i * entrySize;
            number(p, 2, tag!); number(p + 2, 2, type!); number(p + 4, offsetSize, length!);
            number(p + (big ? 12 : 8), type === 3 ? 2 : type === 7 ? offsetSize : 4, value!);
        });
        bytes.fill(page % 256, data, data + 16);
        const link = data - offsetSize;
        links.push(link);
        number(link, offsetSize, page + 1 === count ? 0 : header + (count - page - 1) * stride);
    }
    let reads = 0, readBytes = 0, largest = 0;
    const borrowed = new Uint8Array(4096);
    const source = { size: bytes.length, async read(at: number, length: number) {
        reads++; readBytes += length; largest = Math.max(largest, length);
        borrowed.fill(0); borrowed.set(bytes.subarray(at, at + length));
        return borrowed.subarray(0, length);
    } };
    return { bytes, source, links, number, offsetSize, header, counts: () => ({ reads, readBytes, largest }) };
}
function backing() {
    const bytes = new Uint8Array(16384); let end = 0;
    return { allocate(length: number) { const at = end; end += length; return at; },
        async read(at: number, length: number) { return bytes.subarray(at, at + length); },
        async write(at: number, chunk: Uint8Array) { bytes.set(chunk, at); } } satisfies ImageByteStorage;
}

for (const big of [false, true]) for (const little of [false, true]) {
    it(`retains differing metadata and profiles (big=${big}, little=${little})`, async () => {
        const { bytes, source } = fixture(4, big, little), before = bytes.slice(), signal = new AbortController().signal;
        const read = await createTiffMetadataReader(source, backing(), signal);
        for (const page of [3, 0, 2, 1, 3]) {
            const metadata = await read({ page });
            expect(metadata).toEqual(await readImageMetadataFromSource(source, signal, { page }));
            expect(metadata).toMatchObject({ width: 32 + page % 5, height: 24 + page % 7, pages: 4, icc: new Uint8Array(16).fill(page) });
        }
        await expect(read({ page: -1 })).rejects.toThrow("Invalid TIFF page");
        await expect(read({ page: 0.5 })).rejects.toThrow("Invalid TIFF page");
        await expect(read({ page: 4 })).rejects.toThrow("out of range");
        await expect(read({ page: 0, limitInputPixels: 1 })).rejects.toThrow("pixel limit");
        expect(bytes).toEqual(before);
    });
    it.each(["truncated", "cyclic"])(`validates late %s directories before selection (big=${big}, little=${little})`, async fault => {
        const input = fixture(100, big, little);
        input.number(input.links.at(-1)!, input.offsetSize, fault === "cyclic" ? input.header : input.bytes.length - 1);
        await expect(createTiffMetadataReader(input.source, backing(), new AbortController().signal))
            .rejects.toThrow(fault === "cyclic" ? "Cyclic TIFF directory chain" : "Truncated TIFF directory");
    });
}

it.each([10, 100, 600])("reads %i TIFF frame headers with linear source traffic", async count => {
    const input = fixture(count), signal = new AbortController().signal, before = input.bytes.slice();
    const read = await createTiffMetadataReader(input.source, backing(), signal);
    for (let page = 0; page < count; page++) expect(await read({ page })).toMatchObject({
        width: 32 + page % 5, height: 24 + page % 7, pages: count, icc: new Uint8Array(16).fill(page % 256)
    });
    const { reads, readBytes, largest } = input.counts();
    expect(reads).toBeLessThan(Math.ceil(input.bytes.length / 4096) * 8 + 8);
    expect(readBytes).toBeLessThan(input.bytes.length * 8 + 8192);
    expect(largest).toBeLessThanOrEqual(4096);
    expect(input.bytes).toEqual(before);
});

it.each(["scan", "write", "index", "frame"])("honors cancellation during TIFF %s access", async phase => {
    const input = fixture(100), storage = backing(), controller = new AbortController(), reason = new Error("cancel TIFF");
    let cancel = phase === "scan";
    const source = { size: input.source.size, async read(at: number, length: number) {
        const bytes = await input.source.read(at, length);
        if (cancel) controller.abort(reason);
        return bytes;
    } };
    const originalWrite = storage.write, originalRead = storage.read;
    storage.write = async (at, bytes) => { await originalWrite(at, bytes); if (phase === "write") controller.abort(reason); };
    storage.read = async (at, length) => { const bytes = await originalRead(at, length); if (phase === "index") controller.abort(reason); return bytes; };
    if (phase === "scan" || phase === "write") {
        await expect(createTiffMetadataReader(source, storage, controller.signal)).rejects.toBe(reason);
    } else {
        const read = await createTiffMetadataReader(source, storage, controller.signal);
        cancel = phase === "frame";
        await expect(read({ page: 1 })).rejects.toBe(reason);
    }
});

it("reads a spilled TIFF directory index in arbitrary order and releases its backing", async () => {
    const input = fixture(2200), fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
    onTestFinished(() => fs.destroy());
    const storage = new PagedStorage({ fs, cwd: "/", env: {}, signal }, 1);
    const created = vi.spyOn(fs, "createAnonymous"), released = vi.spyOn(fs, "release");
    try {
        const read = await createTiffMetadataReader(input.source, storage, signal);
        for (const page of [2199, 0, 2048, 1]) expect(await read({ page })).toMatchObject({
            width: 32 + page % 5, height: 24 + page % 7, pages: 2200, icc: new Uint8Array(16).fill(page % 256)
        });
        expect(created).toHaveBeenCalledOnce();
    } finally { await storage.close(); }
    expect(released).toHaveBeenCalledOnce();
});
