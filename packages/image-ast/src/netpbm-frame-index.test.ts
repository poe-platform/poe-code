import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { expect, it, onTestFinished, vi } from "vitest";
import { createNetpbmMetadataReader } from "./codecs/netpbm-metadata-storage.js";
import { readImageMetadataFromSource } from "./codecs/metadata-source.js";
import type { ImageByteStorage } from "./codecs/png-storage.js";

function input(bytes: Uint8Array) {
    const borrowed = new Uint8Array(4096);
    return { size: bytes.length, read: vi.fn(async (at: number, length: number) => {
        borrowed.fill(0); borrowed.set(bytes.subarray(at, at + length));
        return borrowed.subarray(0, length);
    }) };
}
function backing() {
    const bytes = new Uint8Array(32768); let end = 0;
    return { allocate(length: number) { const at = end; end += length; return at; },
        async read(at: number, length: number) { return bytes.subarray(at, at + length); },
        async write(at: number, chunk: Uint8Array) { bytes.set(chunk, at); } } satisfies ImageByteStorage;
}
const frames = [
    Buffer.from("P1\n#bits\n2 1\n01\n"),
    Buffer.from("P2\n#gray\n2 1\n15\n5 6\n\n"),
    Buffer.from("P3\n#color\n1 1\n255\n1 2 3\n\n"),
    Buffer.from("P4\n#packed\n9 1\n\x00\x40"),
    Buffer.concat([Buffer.from("P5\n#wide gray\n1 1\n65535\n"), Buffer.from([128, 255])]),
    Buffer.concat([Buffer.from("P6\n#wide color\n1 1\n4294967295\n"), Buffer.alloc(12, 255)]),
    Buffer.concat([Buffer.from("P7\n#cmyk alpha\nWIDTH 1\nHEIGHT 1\nDEPTH 5\nMAXVAL 65535\nTUPLTYPE CMYK_ALPHA\nENDHDR\n"), Buffer.alloc(10, 255)])
];

it("retains every variant's dimensions, comments, depth and channels with borrowed source buffers", async () => {
    const bytes = Buffer.concat(frames), before = bytes.slice(), source = input(bytes), signal = new AbortController().signal;
    const index = await createNetpbmMetadataReader(source, backing(), signal);
    expect(index.format).toBe("pbm");
    expect(await index.read()).toEqual(await readImageMetadataFromSource(source, signal));
    for (const page of [6, 0, 5, 1, 4, 2, 3, 6]) {
        expect(await index.read({ page })).toEqual(await readImageMetadataFromSource(source, signal, { page }));
    }
    for (const page of [-1, 0.5, frames.length]) await expect(index.read({ page })).rejects.toThrow("page out of range");
    await expect(index.read({ page: 3, limitInputPixels: 1 })).rejects.toThrow("pixel limit");
    expect(bytes).toEqual(before);
});

it.each([
    ["P1\n1 1\n0\n", 2],
    ["P2\n1 1\n255\n0\n", 1],
    ["P2\n1 1\n255\n0\n\n", 2],
    ["P3\n1 1\n255\n0 0 0\n", 1],
    ["P3\n1 1\n255\n0 0 0\n\n", 2],
    ["P5\n1 1\n255\n\x00\n", 1],
    ["P5\n1 1\n255\n\x00", 2]
])("preserves the declared ASCII and binary frame boundary for %j", async (first, count) => {
    const bytes = Buffer.concat([Buffer.from(first as string), Buffer.from("P5\n1 1\n255\n\x11")]);
    const source = input(bytes), signal = new AbortController().signal;
    const index = await createNetpbmMetadataReader(source, backing(), signal);
    expect((await index.read()).pages ?? 1).toBe(count);
    expect(await index.read()).toEqual(await readImageMetadataFromSource(source, signal));
});

it.each([
    "P5\n0 1\n255\n", "P5\n1 1\n0\n", "P8\n1 1\n255\n", "P7\nWIDTH 1\n",
    "P7\nWIDTH 0\nHEIGHT 1\nDEPTH 3\nMAXVAL 255\nENDHDR\n",
    "P4\n9 1\n\x00", "P5\n2 1\n255\n\x00",
    "P7\nWIDTH 2\nHEIGHT 1\nDEPTH 3\nMAXVAL 255\nTUPLTYPE RGB\nENDHDR\n\x00"
])("preserves rejection of malformed/truncated trailing frame %j", async tail => {
    const bytes = Buffer.concat([Buffer.from("P5\n1 1\n255\n\x11"), Buffer.from(tail)]), source = input(bytes);
    const signal = new AbortController().signal;
    await expect(readImageMetadataFromSource(source, signal)).rejects.toThrow();
    await expect(createNetpbmMetadataReader(source, backing(), signal)).rejects.toThrow();
});

// Ping currently accepts truncated P6 rasters; full decoding rejects them. Indexing must not change that contract.
it("preserves PPM ping's truncated-raster metadata behavior", async () => {
    const source = input(Buffer.from("P6\n2 1\n255\n\x00")), signal = new AbortController().signal;
    const index = await createNetpbmMetadataReader(source, backing(), signal);
    expect(await index.read()).toEqual(await readImageMetadataFromSource(source, signal));
});

it.each(["scan", "write", "index", "frame"])("honors cancellation during Netpbm %s access", async phase => {
    const source = input(Buffer.concat(Array.from({ length: 100 }, () => Buffer.concat([Buffer.from("P6\n32 32\n255\n"), Buffer.alloc(3072)]))));
    const storage = backing(), controller = new AbortController(), reason = new Error("cancel Netpbm");
    let cancel = phase === "scan";
    const readSource = source.read.getMockImplementation()!;
    source.read.mockImplementation(async (at, length) => {
        const bytes = await readSource(at, length);
        if (cancel) controller.abort(reason);
        return bytes;
    });
    const originalWrite = storage.write, originalRead = storage.read;
    storage.write = async (at, bytes) => { await originalWrite(at, bytes); if (phase === "write") controller.abort(reason); };
    storage.read = async (at, length) => { const bytes = await originalRead(at, length); if (phase === "index") controller.abort(reason); return bytes; };
    if (phase === "scan" || phase === "write") {
        await expect(createNetpbmMetadataReader(source, storage, controller.signal)).rejects.toBe(reason);
    } else {
        const index = await createNetpbmMetadataReader(source, storage, controller.signal);
        cancel = phase === "frame";
        await expect(index.read({ page: 0 })).rejects.toBe(reason);
    }
});

it("spills a bounded offset index, reads arbitrary pages and releases its backing", async () => {
    const bytes = Buffer.concat(Array.from({ length: 2200 }, (_, page) => Buffer.concat([
        Buffer.from(`P5\n#${page}\n${page % 2 + 1} 1\n255\n`), Buffer.alloc(page % 2 + 1)
    ]))), source = input(bytes), fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
    onTestFinished(() => fs.destroy());
    const storage = new PagedStorage({ fs, cwd: "/", env: {}, signal }, 1);
    const created = vi.spyOn(fs, "createAnonymous"), released = vi.spyOn(fs, "release");
    try {
        const index = await createNetpbmMetadataReader(source, storage, signal);
        for (const page of [2199, 0, 2048, 1]) expect(await index.read({ page })).toMatchObject({
            width: page % 2 + 1, height: 1, properties: { comment: `${page}\n` }
        });
        expect(created).toHaveBeenCalledOnce();
        expect(Math.max(...source.read.mock.calls.map(call => call[1]))).toBeLessThanOrEqual(4096);
    } finally { await storage.close(); }
    expect(released).toHaveBeenCalledOnce();
});

it("rejects short source and index reads", async () => {
    const source = input(Buffer.concat(frames)), storage = backing(), signal = new AbortController().signal;
    const index = await createNetpbmMetadataReader(source, storage, signal);
    storage.read = async () => new Uint8Array(7);
    await expect(index.read({ page: 0 })).rejects.toThrow("Truncated Netpbm index storage");
    source.read.mockResolvedValue(new Uint8Array(1));
    await expect(createNetpbmMetadataReader(source, backing(), signal)).rejects.toThrow("Truncated Netpbm source");
});
