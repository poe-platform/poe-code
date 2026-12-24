import { deflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { createApngMetadataReader } from "./apng-input.js";
import { withIdentifyFiles } from "./identify-file.js";
import { expect, it, onTestFinished, vi } from "vitest";
import { makeChunk, PNG_SIGNATURE } from "../tests/png-chunk.js";
import { runIdentifyCli } from "./index.js";
import { registerInternalYieldCheckpoint } from "safe-bash-contracts/yield";

function animation(count = 100) {
    const header = Buffer.alloc(13);
    header.writeUInt32BE(128); header.writeUInt32BE(128, 4); header[8] = 8; header[9] = 6;
    const control = Buffer.alloc(8); control.writeUInt32BE(count);
    const chunks: Uint8Array[] = [PNG_SIGNATURE, makeChunk("IHDR", header), makeChunk("acTL", control)];
    const pixels = deflateSync(Buffer.alloc(128 * (128 * 4 + 1)));
    let sequence = 0;
    for (let index = 0; index < count; index++) {
        const frame = Buffer.alloc(26);
        frame.writeUInt32BE(sequence++); frame.writeUInt32BE(128, 4); frame.writeUInt32BE(128, 8);
        frame.writeUInt16BE(index + 1, 20); frame.writeUInt16BE(100, 22); frame[24] = index % 3;
        chunks.push(makeChunk("fcTL", frame));
        const prefix = Buffer.alloc(4); prefix.writeUInt32BE(sequence);
        if (index) sequence++;
        chunks.push(makeChunk(index ? "fdAT" : "IDAT", index ? Buffer.concat([prefix, pixels]) : pixels));
    }
    chunks.push(makeChunk("IEND", new Uint8Array()));
    return Buffer.concat(chunks);
}

it.each([10, 100, 1000])("bounds metadata task turns for %i frames with frozen clocks", async count => {
    const bytes = animation(count), fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
    const storage = new PagedStorage({ fs, cwd: "/", env: {}, signal });
    onTestFinished(async () => { await storage.close(); fs.destroy(); });
    const turns = vi.spyOn(globalThis, "setImmediate");
    const date = vi.spyOn(Date, "now").mockReturnValue(0);
    const clock = vi.spyOn(performance, "now").mockReturnValue(0);
    onTestFinished(() => { turns.mockRestore(); date.mockRestore(); clock.mockRestore(); });
    let checkpoints = 0;
    registerInternalYieldCheckpoint(signal, () => { checkpoints++; });
    const read = await createApngMetadataReader({ size: bytes.length, async read(position, length) {
        return bytes.subarray(position, position + length);
    } }, storage, signal);
    expect(turns.mock.calls.length).toBeGreaterThanOrEqual(Math.ceil(count / 32));
    expect(turns.mock.calls.length).toBeLessThanOrEqual(Math.ceil((count * 8 + 5) / 256));
    expect(checkpoints).toBeGreaterThanOrEqual(count * 8);
    for (let page = 0; page < count; page++) {
        const metadata = await read({ page });
        expect(metadata).toMatchObject({ width: 128, height: 128, pages: count });
        expect(await metadata.storedDelay!.at(page)).toBe((page + 1) * 10);
    }
});

it.each(["pre-abort", "initial-task", "write", "queued-write", "cpu"])("checks metadata cancellation at %s", async mode => {
    const bytes = animation(1000), fs = createMemoryFuseFileSystem(), controller = new AbortController();
    const { signal } = controller, reason = new Error("metadata cancelled");
    const storage = new PagedStorage({ fs, cwd: "/", env: {}, signal });
    onTestFinished(async () => { await storage.close(); fs.destroy(); });
    let reads = 0, writes = 0, checkpoints = 0;
    const write = storage.write.bind(storage);
    vi.spyOn(storage, "write").mockImplementation(async (...args) => {
        await write(...args);
        if (++writes !== 1) return;
        if (mode === "write") controller.abort(reason);
        if (mode === "queued-write") setImmediate(() => controller.abort(reason));
    });
    registerInternalYieldCheckpoint(signal, () => {
        if (++checkpoints === 20 && mode === "cpu") throw reason;
    });
    if (mode === "pre-abort") controller.abort(reason);
    if (mode === "initial-task") setImmediate(() => controller.abort(reason));
    await expect(createApngMetadataReader({ size: bytes.length, async read(position, length) {
        reads++;
        return bytes.subarray(position, position + length);
    } }, storage, signal)).rejects.toBe(reason);
    if (mode === "pre-abort" || mode === "initial-task") expect(reads).toBe(0);
    if (mode === "write") expect(writes).toBeLessThanOrEqual(2);
    if (mode === "queued-write") { expect(writes).toBeGreaterThan(0); expect(writes).toBeLessThanOrEqual(64); }
    if (mode === "cpu") expect(checkpoints).toBe(20);
});

it.each(["", "[0]", "[-1]", "[98-99]", "[99,0,99]"])("scans a retained APNG once for metadata %s", async selector => {
    const bytes = animation(), fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    expect(bytes.length).toBeGreaterThan(4096);
    await writeFuseFile(fs, "/input.png", bytes);
    const read = vi.spyOn(fs, "read"), open = vi.spyOn(fs, "open"), release = vi.spyOn(fs, "release");
    const writes = vi.spyOn(fs, "write");
    const charges: number[] = [];
    const frames = selector === "[0]" ? [0] : selector === "[-1]" ? [99] : selector === "[98-99]" ? [98, 99] : selector ? [99, 0, 99] : Array.from({ length: 100 }, (_, i) => i);
    expect(await runIdentifyCli(["-ping", "-format", "%s %w %h %n;", `APNG:/input.png${selector}`], {
        filesystem: fs, cwd: "/", inputBudget: { check(total) { charges.push(total); } }
    })).toEqual({ exitCode: 0, stdout: frames.map(i => `${i} 128 128 ${frames.length};`).join(""), stderr: "" });
    const positions = read.mock.calls.map(call => Number(call[2]));
    expect(positions).toEqual([...positions].sort((a, b) => a - b));
    expect(new Set(positions).size).toBe(positions.length);
    expect(positions.length).toBeLessThanOrEqual(Math.ceil(bytes.length / 4096) + 1);
    expect(charges).toEqual([bytes.length]);
    expect(writes).not.toHaveBeenCalled();
    expect(open).toHaveBeenCalledOnce();
    expect(release).toHaveBeenCalledOnce();
});


it.each(["sequence", "bounds", "count", "truncated"])("rejects late %s errors before returning frame zero", async fault => {
    let bytes = animation();
    const last = bytes.lastIndexOf("fcTL");
    if (fault === "sequence") bytes.writeUInt32BE(999, last + 4);
    if (fault === "bounds") bytes.writeUInt32BE(129, last + 8);
    if (fault === "count") bytes.writeUInt32BE(101, bytes.indexOf("acTL") + 4);
    if (fault === "truncated") bytes = bytes.subarray(0, -12);
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/input.png", bytes);
    const open = vi.spyOn(fs, "open"), release = vi.spyOn(fs, "release");
    expect(await runIdentifyCli(["-ping", "-format", "%s", "APNG:/input.png[0]"], { filesystem: fs, cwd: "/" }))
        .toMatchObject({ exitCode: 1, stdout: "" });
    expect(open).toHaveBeenCalledOnce();
    expect(release).toHaveBeenCalledOnce();
});

it.each(["input-budget", "storage", "cancel", "revision"])("cleans up a retained APNG after %s failure", async fault => {
    const bytes = animation(), fs = createMemoryFuseFileSystem(), controller = new AbortController();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/input.png", bytes);
    const open = vi.spyOn(fs, "open"), release = vi.spyOn(fs, "release");
    const reason = new Error("metadata storage exhausted");
    if (fault === "storage") {
        const write = vi.spyOn(PagedStorage.prototype, "write").mockRejectedValue(reason);
        onTestFinished(() => write.mockRestore());
    }
    let output = false;
    const result = runIdentifyCli(["-ping", "APNG:/input.png"], {
        filesystem: fs, cwd: "/",
        inputBudget: { check(total) { if (fault === "input-budget" && total > bytes.length - 1) throw reason; } },
        stdout: { async write() {
            if (output) return;
            output = true;
            if (fault === "cancel") controller.abort(reason);
            if (fault === "revision") await writeFuseFile(fs, "/input.png", animation(2));
        } }
    }, undefined, controller.signal);
    if (fault === "revision") await expect(result).rejects.toMatchObject({ code: "EAGAIN" });
    else if (fault === "storage") expect(await result).toMatchObject({ exitCode: 1, stdout: "", stderr: expect.stringContaining(reason.message) });
    else await expect(result).rejects.toBe(reason);
    expect(release.mock.calls.length).toBe(open.mock.calls.length);
    expect(open).toHaveBeenCalled();
});

it("checks options on reused frames and discards metadata between commands", async () => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/input.png", animation());
    await withIdentifyFiles({ filesystem: fs, cwd: "/" }, undefined, new AbortController().signal, async read => {
        for (const page of [99, 0, 99]) {
            expect(await read("APNG:/input.png", { page }, false, async metadata => {
                expect(metadata).toMatchObject({ pages: 100, disposal: 2 });
                expect(await metadata.storedDelay!.at(page)).toBe((page + 1) * 10);
                return "metadata";
            })).toHaveProperty("formatted", "metadata");
        }
        expect(await read("APNG:/input.png", { page: 0, limitInputPixels: 100 }, false))
            .toHaveProperty("error.message", "Input image exceeds pixel limit (128x128 > 100)");
        expect(await read("APNG:/input.png", { page: 100 }, false)).toHaveProperty("error.message", "invalid image index 100");
    });
    await writeFuseFile(fs, "/input.png", animation(2));
    expect(await runIdentifyCli(["-ping", "-format", "%s %n %T;", "APNG:/input.png"], { filesystem: fs, cwd: "/" }))
        .toEqual({ exitCode: 0, stdout: "0 2 1;1 2 2;", stderr: "" });
});

it.each([16383, 32768 + 45 + 128])("admits metadata to bounded storage and releases its %i-byte budget", async maximum => {
    const bytes = animation(300), fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
    onTestFinished(() => fs.destroy());
    let live = 0, peak = 0;
    const storage = new PagedStorage({ fs, cwd: "/", env: {}, signal, memoryBudget: { reserve(size) {
        if (live + size > maximum) throw new Error("metadata budget exceeded");
        live += size; peak = Math.max(peak, live);
        return () => { live -= size; };
    } } });
    const opened = vi.spyOn(fs, "createAnonymous"), released = vi.spyOn(fs, "release");
    try {
        const result = createApngMetadataReader({ size: bytes.length, async read(position, length) { return bytes.subarray(position, position + length); } }, storage, signal);
        if (maximum === 16383) await expect(result).rejects.toThrow("metadata budget exceeded");
        else {
            const read = await result;
            const metadata = await read({ page: 299 });
            expect(metadata).toMatchObject({ width: 128, height: 128, pages: 300, disposal: 2 });
            expect(await metadata.storedDelay!.at(299)).toBe(3000);
            expect(opened).toHaveBeenCalledOnce();
            expect(peak).toBeLessThanOrEqual(maximum);
        }
    } finally { await storage.close(); }
    expect(live).toBe(0);
    expect(released.mock.calls.length).toBe(opened.mock.calls.length);
});
