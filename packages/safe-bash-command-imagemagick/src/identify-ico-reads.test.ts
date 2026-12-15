import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { readImageMetadata, readImageMetadataFromSource } from "@poe-code/image-ast/portable";
import { crc32, deflateSync } from "node:zlib";
import { expect, it, onTestFinished, vi } from "vitest";
import { runIdentifyCli, runIdentifyCliSync } from "./index.js";
import { retainIdentifyIcoDirectory } from "./identify-ico.js";

function chunk(type: string, data: Uint8Array) {
    const bytes = Buffer.alloc(data.length + 12);
    bytes.writeUInt32BE(data.length); bytes.write(type, 4); bytes.set(data, 8);
    bytes.writeUInt32BE(crc32(bytes.subarray(4, -4)), bytes.length - 4);
    return bytes;
}

function icon(count: number, kind: number, png: boolean) {
    const directory = Buffer.alloc(6 + count * 16);
    directory.writeUInt16LE(kind, 2); directory.writeUInt16LE(count, 4);
    let position = directory.length;
    const payloads = Array.from({ length: count }, (_, page) => {
        const width = 7 + page % 5, height = 6 + page % 7;
        let payload: Buffer;
        if (png) {
            const header = Buffer.alloc(13);
            header.writeUInt32BE(width); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 6;
            const raster = Buffer.alloc(height * (1 + width * 4));
            for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
                const p = y * (1 + width * 4) + 1 + x * 4;
                raster[p] = page; raster[p + 1] = x; raster[p + 2] = y; raster[p + 3] = 255;
            }
            payload = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", header), chunk("IDAT", deflateSync(raster)), chunk("IEND", new Uint8Array())]);
        } else {
            payload = Buffer.alloc(40 + width * height * 4 + Math.ceil(width / 32) * 4 * height);
            payload.writeUInt32LE(40); payload.writeInt32LE(width, 4); payload.writeInt32LE(height * 2, 8);
            payload.writeUInt16LE(1, 12); payload.writeUInt16LE(32, 14);
            for (let p = 40; p < 40 + width * height * 4; p += 4) { payload[p + 2] = page; payload[p + 3] = 255; }
        }
        const entry = 6 + page * 16;
        directory[entry] = width; directory[entry + 1] = height;
        directory.writeUInt16LE(kind === 1 ? 1 : 3, entry + 4);
        directory.writeUInt16LE(kind === 1 ? 32 : 5, entry + 6);
        directory.writeUInt32LE(payload.length, entry + 8); directory.writeUInt32LE(position, entry + 12);
        position += payload.length;
        return payload;
    });
    return Buffer.concat([directory, ...payloads]);
}

it.each([[1, false], [2, false], [1, true], [2, true]] as const)("retains the directory across 100 compact frames (kind %i, PNG %s)", async (kind, png) => {
    const bytes = icon(100, kind, png), fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/in.ico", bytes);
    const read = vi.spyOn(fs, "read"), open = vi.spyOn(fs, "open"), release = vi.spyOn(fs, "release");
    const charges: number[] = [];
    const result = await runIdentifyCli(["-ping", "-format", "%s %w %h %n\\n", "/in.ico"], {
        filesystem: fs, cwd: "/", inputBudget: { check(total) { charges.push(total); } }
    });
    expect(result).toEqual({ exitCode: 0, stderr: "", stdout: Array.from({ length: 100 }, (_, page) => `${page} ${7 + page % 5} ${6 + page % 7} 100\n`).join("") });
    expect(bytes.length).toBeGreaterThan(4096 * 4);
    expect(read.mock.calls.length).toBeLessThanOrEqual(Math.ceil(bytes.length / 4096) + 4);
    expect(read.mock.calls.reduce((sum, call) => sum + call[3], 0)).toBeLessThan(bytes.length + 4 * 4096);
    expect(open).toHaveBeenCalledOnce(); expect(release).toHaveBeenCalledOnce();
    expect(charges).toEqual([bytes.length]);
    expect(Buffer.from(await readFuseFile(fs, "/in.ico"))).toEqual(bytes);
});

it.each(["directory", "range", "dib", "png"])("preserves malformed ICO %s validation and cleanup", async fault => {
    let bytes = icon(100, 2, fault === "png");
    const entry = 6 + 99 * 16, payload = bytes.readUInt32LE(entry + 12);
    if (fault === "directory") bytes = bytes.subarray(0, 6 + 100 * 16 - 1);
    if (fault === "range") bytes.writeUInt32LE(bytes.length, entry + 12);
    if (fault === "dib") bytes.writeUInt32LE(999, payload + 4);
    if (fault === "png") bytes[entry] = 1;
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/in.ico", bytes);
    const open = vi.spyOn(fs, "open"), release = vi.spyOn(fs, "release");
    // Requesting pixels retains the PNG payload/directory dimension check.
    const args = [...(fault === "png" ? [] : ["-ping"]), "-format", fault === "png" ? "%[pixel:p{0,0}]" : "%w", "/in.ico[0,99]"];
    const result = await runIdentifyCli(args, { filesystem: fs, cwd: "/" });
    expect(result.exitCode).toBe(1);
    expect(result).toEqual(runIdentifyCliSync(args, new Map([["/in.ico", bytes]])));
    expect(open).toHaveBeenCalledOnce(); expect(release).toHaveBeenCalledOnce();
    expect(Buffer.from(await readFuseFile(fs, "/in.ico"))).toEqual(bytes);
});

it.each(["read", "output"])("releases the owned ICO input on %s cancellation", async phase => {
    const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error("cancel ICO");
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/in.ico", icon(100, 1, false));
    const original = fs.read.bind(fs), release = vi.spyOn(fs, "release");
    if (phase === "read") vi.spyOn(fs, "read").mockImplementation(async (...args) => {
        const bytes = await original(...args);
        if (args[2] > 4096n) controller.abort(reason);
        return bytes;
    });
    await expect(runIdentifyCli(["-ping", "/in.ico"], { filesystem: fs, cwd: "/", stdout: { async write() {
        if (phase === "output") controller.abort(reason);
    } } }, undefined, controller.signal)).rejects.toBe(reason);
    expect(release).toHaveBeenCalledOnce();
});

it("propagates a payload read failure through the retained directory and releases the input", async () => {
    const fs = createMemoryFuseFileSystem(), reason = new Error("payload read failed");
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/in.ico", icon(100, 1, false));
    const original = fs.read.bind(fs), release = vi.spyOn(fs, "release");
    vi.spyOn(fs, "read").mockImplementation(async (...args) => {
        if (args[2] > 4096n) throw reason;
        return original(...args);
    });
    await expect(runIdentifyCli(["-ping", "/in.ico"], { filesystem: fs, cwd: "/" })).rejects.toBe(reason);
    expect(release).toHaveBeenCalledOnce();
});

it("verifies same-size revisions and reads a replacement directory on the next invocation", async () => {
    const fs = createMemoryFuseFileSystem(), bytes = icon(100, 1, false);
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/in.ico", bytes);
    const replacement = Buffer.from(bytes); replacement.writeUInt16LE(2, 2);
    let changed = false;
    const release = vi.spyOn(fs, "release");
    await expect(runIdentifyCli(["-ping", "/in.ico"], { filesystem: fs, cwd: "/", stdout: { async write() {
        if (!changed) { changed = true; await writeFuseFile(fs, "/in.ico", replacement); }
    } } })).rejects.toMatchObject({ code: "EAGAIN" });
    expect(release).toHaveBeenCalledTimes(2); // Input and the mutation's writer.
    expect(await runIdentifyCli(["-ping", "-format", "%m", "/in.ico[99]"], { filesystem: fs, cwd: "/" }))
        .toEqual({ exitCode: 0, stderr: "", stdout: "CUR" });
});

it("retains large directories in spillable storage and keeps payloads in the owned source", async () => {
    const bytes = icon(1100, 1, true), fs = createMemoryFuseFileSystem(), controller = new AbortController();
    onTestFinished(() => fs.destroy());
    const signal = controller.signal, storage = new PagedStorage({ fs, cwd: "/", env: {}, signal }, 1);
    const create = vi.spyOn(fs, "createAnonymous"), release = vi.spyOn(fs, "release");
    const source = { size: bytes.length, read: vi.fn(async (position: number, count: number) => bytes.subarray(position, position + count)) };
    try {
        const retained = await retainIdentifyIcoDirectory(source, storage, signal, 1100);
        expect(source.read.mock.calls.every(([position, count]) => position + count <= 6 + 1100 * 16 && count <= 4096)).toBe(true);
        expect(create).toHaveBeenCalledOnce();
        for (const page of [1099, 0, 1024, 1099])
            expect(await readImageMetadataFromSource(retained, signal, { page })).toEqual(readImageMetadata(bytes, { page }));
        // Reads can span storage pages and the directory/payload boundary.
        expect(Buffer.from(await retained.read(0, 20000))).toEqual(bytes.subarray(0, 20000));
        const reason = new Error("cancel retained directory"); controller.abort(reason);
        await expect(retained.read(0, 6)).rejects.toBe(reason);
    } finally { await storage.close(); }
    expect(release).toHaveBeenCalledOnce();
});

it.each(["file", "stdin", "sequential"] as const)("preserves ICO/CUR selectors and selected counts from %s", async route => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    if (route === "sequential") vi.spyOn(fs, "fileInfo").mockResolvedValue({ seekable: false });
    for (const kind of [1, 2]) {
        const bytes = icon(100, kind, false);
        await writeFuseFile(fs, "/in.ico", bytes);
        const path = route === "stdin" ? "ico:-" : "/in.ico";
        for (const selector of ["[99]", "[99,0,99]", "[98-99]"]) {
            const args = ["-ping", "-format", "%s %w %h %n %m\\n", path + selector];
            expect(await runIdentifyCli(args, { filesystem: fs, cwd: "/" }, bytes))
                .toEqual(runIdentifyCliSync(args, new Map([["/in.ico", bytes]]), bytes));
        }
    }
});
