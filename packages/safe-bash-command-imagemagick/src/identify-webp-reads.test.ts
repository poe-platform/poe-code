import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { expect, it, onTestFinished, vi } from "vitest";
import { createIdentifyCommand, runIdentifyCli, runIdentifyCliSync } from "./index.js";
import { withIdentifyFiles } from "./identify-file.js";

// cwebp/webpmux lossless 2x1 red/blue frames; all pixels and complete frame
// output verified with ImageMagick 7.1.2-37. Repeat ANMF chunks, not raster data.
const pair = Buffer.from("UklGRoQAAABXRUJQVlA4WAoAAAACAAAAAQAAAAAAQU5JTQYAAAD/////AABBTk1GKAAAAAAAAAAAAAEAAAAAAEYAAAJWUDhMDwAAAC8BAAAABxD9j/4HIqL/AQBBTk1GKAAAAAAAAAAAAAEAAAAAAIIAAAJWUDhMDwAAAC8BAAAABxDR//4HIqL/AQA=", "base64");
function animation(count: number) {
    const bytes = Buffer.concat([pair.subarray(0, 44), ...Array.from({ length: count }, (_, i) => pair.subarray(44 + i % 2 * 48, 92 + i % 2 * 48))]);
    bytes.writeUInt32LE(bytes.length - 8, 4);
    return bytes;
}

it.each([84, 85, 100, 500])("identifies all %i WebP frames with input-linear reads across the 4 KiB boundary", async count => {
    const bytes = animation(count), fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/in.webp", bytes);
    const read = vi.spyOn(fs, "read"), open = vi.spyOn(fs, "open"), release = vi.spyOn(fs, "release"), write = vi.spyOn(fs, "write");
    const argumentValues = createCommandArguments(["-ping", "-format", "%s %w %h %n\\n", `/in.webp[0-${count - 1}]`]);
    let stdout = "", stderr = "";
    const result = await createIdentifyCommand().execute({
        command: "identify", args: argumentValues.args, argumentValues, fs, cwd: "/", env: {},
        signal: new AbortController().signal, stdin: (async function* () {})(),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    expect({ ...result, stdout, stderr }).toEqual({ exitCode: 0, stderr: "", stdout: Array.from({ length: count }, (_, i) => `${i} 2 1 ${count}\n`).join("") });
    expect(read.mock.calls.reduce((sum, call) => sum + call[3], 0)).toBeLessThanOrEqual(bytes.length * 2);
    expect(read.mock.calls.length).toBeLessThanOrEqual(Math.ceil(bytes.length / 4096) * 2);
    expect(open).toHaveBeenCalledOnce();
    expect(release).toHaveBeenCalledOnce();
    expect(write).not.toHaveBeenCalled();
    expect(bytes.equals(await readFuseFile(fs, "/in.webp"))).toBe(true);
});

it.each(["file", "stdin", "sequential"])("preserves complete and selected WebP frames from %s", async route => {
    const bytes = animation(100), fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/in.webp", bytes);
    if (route === "sequential") vi.spyOn(fs, "fileInfo").mockResolvedValue({ seekable: false });
    for (const selector of ["[0-99]", "[99]", "[99,0,42,99]", "[4-1]", "[100]"]) {
        const args = ["-ping", "-format", "%s %w %h %n %g %T %D %[profiles]\\n", (route === "stdin" ? "webp:-" : "/in.webp") + selector];
        const expected = runIdentifyCliSync(args, new Map([["/in.webp", bytes]]), bytes);
        const charges: number[] = [];
        expect(await runIdentifyCli(args, {
            filesystem: fs, cwd: "/", inputBudget: { check(total) { charges.push(total); } }
        }, route === "stdin" ? bytes : undefined)).toEqual(expected);
        expect(charges.at(-1)).toBe(bytes.length);
        if (route === "file") expect(charges).toHaveLength(1);
    }
});

it.each(["read", "output"])("closes the retained WebP input when %s is cancelled", async phase => {
    const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error("cancel WebP");
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/in.webp", animation(500));
    const original = fs.read.bind(fs), open = vi.spyOn(fs, "open"), release = vi.spyOn(fs, "release");
    if (phase === "read") vi.spyOn(fs, "read").mockImplementation(async (...args) => {
        const bytes = await original(...args);
        if (args[2] >= 4096n) controller.abort(reason);
        return bytes;
    });
    await expect(runIdentifyCli(["-ping", "/in.webp[0-499]"], { filesystem: fs, cwd: "/", stdout: { async write() {
        if (phase === "output") controller.abort(reason);
    } } }, undefined, controller.signal)).rejects.toBe(reason);
    expect(open).toHaveBeenCalledOnce();
    expect(release).toHaveBeenCalledOnce();
});

it("scopes WebP metadata to each retained input and verifies mutations", async () => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    for (const count of [2, 3]) {
        await writeFuseFile(fs, "/in.webp", animation(count));
        expect(await runIdentifyCli(["-ping", "-format", "%n;", `/in.webp[0-${count - 1}]`], { filesystem: fs, cwd: "/" }))
            .toEqual({ exitCode: 0, stderr: "", stdout: `${count};`.repeat(count) });
    }
    let changed = false;
    await expect(runIdentifyCli(["-ping", "/in.webp[0-2]"], { filesystem: fs, cwd: "/", stdout: { async write() {
        if (!changed) {
            changed = true;
            const replacement = animation(3); replacement[68] = replacement[68]! ^ 1;
            await writeFuseFile(fs, "/in.webp", replacement);
        }
    } } })).rejects.toMatchObject({ code: "EAGAIN" });
});

it("still applies per-inspection pixel limits after a WebP scan", async () => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/in.webp", pair);
    await withIdentifyFiles({ filesystem: fs, cwd: "/" }, undefined, new AbortController().signal, async read => {
        expect(await read("/in.webp", {}, false)).toHaveProperty("metadata.pages", 2);
        expect(await read("/in.webp", { page: 1, limitInputPixels: 1 }, false)).toHaveProperty("error.message", "Input image exceeds pixel limit (2x1 > 1)");
    });
});

it.each(["partial", "empty", "error"])("preserves %s input read behavior and releases WebP handles", async fault => {
    const bytes = animation(100), fs = createMemoryFuseFileSystem(), reason = new Error("WebP read failed");
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/in.webp", bytes);
    const original = fs.read.bind(fs), open = vi.spyOn(fs, "open"), release = vi.spyOn(fs, "release");
    vi.spyOn(fs, "read").mockImplementation(async (ino, fh, offset, size, options) => {
        if (offset >= 4096n && fault === "empty") return new Uint8Array();
        if (offset >= 4096n && fault === "error") throw reason;
        return original(ino, fh, offset, fault === "partial" ? Math.min(size, 257) : size, options);
    });
    const result = await runIdentifyCli(["-ping", "-format", "%s;", "/in.webp[99,0,99]"], { filesystem: fs, cwd: "/" });
    if (fault === "partial") expect(result).toEqual({ exitCode: 0, stderr: "", stdout: "0;1;2;" });
    else {
        expect(result).toMatchObject({ exitCode: 1, stdout: "" });
        expect(result.stderr).toContain(fault === "empty" ? "EIO: input/output error" : reason.message);
    }
    expect(open).toHaveBeenCalledOnce();
    expect(release).toHaveBeenCalledOnce();
});

it("validates late WebP frame records before caching the first frame", async () => {
    const bytes = animation(100), fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    bytes.writeUInt32LE(16, 44 + 99 * 48 + 4);
    await writeFuseFile(fs, "/in.webp", bytes);
    const open = vi.spyOn(fs, "open"), release = vi.spyOn(fs, "release");
    const result = await runIdentifyCli(["-ping", "/in.webp[0]"], { filesystem: fs, cwd: "/" });
    expect(result.exitCode).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("Invalid WebP frame");
    expect(open).toHaveBeenCalledOnce();
    expect(release).toHaveBeenCalledOnce();
});

it("preserves profiles, partial frame offsets, dimensions and pixels after a cached scan", async () => {
    // libwebp: 8x6 red canvas, then a 2x2 blue update at +6+4, delays 70/190 ms.
    const partial = Buffer.from("UklGRooAAABXRUJQVlA4WAoAAAACAAAABwAABQAAQU5JTQYAAAD/////AwBBTk1GLAAAAAAAAAAAAAcAAAUAAEYAAAJWUDhMFAAAAC8HQAEABxD9j/4HAILwv20iov8hQU5NRioAAAADAAACAAABAAABAAC+AAAAVlA4TBIAAAAvAUAAAA8Q87//8x8OViCi/xE=", "base64");
    const profile = Buffer.from('<x:xmpmeta xmlns:x="adobe:ns:meta/"/>');
    const chunk = Buffer.alloc(8 + profile.length + (profile.length & 1));
    chunk.write("XMP "); chunk.writeUInt32LE(profile.length, 4); chunk.set(profile, 8);
    const bytes = Buffer.concat([partial, chunk]);
    bytes[20] = bytes[20]! | 4;
    bytes.writeUInt32LE(bytes.length - 8, 4);
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/in.webp", bytes);
    for (const mode of ["-ping", "+ping"]) {
        const args = [mode, "-format", "%s %w %h %n %g %T %D %[profiles] %[pixel:p{0,0}]\\n", "/in.webp[1,0,1]"];
        const expected = runIdentifyCliSync(args, new Map([["/in.webp", bytes]]));
        expect(expected.exitCode, expected.stderr).toBe(0);
        expect(expected.stdout).toContain("xmp");
        expect(await runIdentifyCli(args, { filesystem: fs, cwd: "/" })).toEqual(expected);
    }
    await withIdentifyFiles({ filesystem: fs, cwd: "/" }, undefined, new AbortController().signal, async read => {
        for (const page of [0, 1, 0]) expect(await read("/in.webp", { page }, false)).toHaveProperty("metadata.xmp", new Uint8Array(profile));
    });
});

it("retires the WebP metadata when switching inputs within an invocation", async () => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/first.webp", pair);
    await writeFuseFile(fs, "/second.webp", animation(3));
    const open = vi.spyOn(fs, "open"), release = vi.spyOn(fs, "release");
    expect(await runIdentifyCli(["-ping", "-format", "%n;", "/first.webp[0-1]", "/second.webp[0-2]", "/first.webp[1]"], { filesystem: fs, cwd: "/" }))
        .toEqual({ exitCode: 0, stderr: "", stdout: "2;2;3;3;3;1;" });
    expect(open).toHaveBeenCalledTimes(3);
    expect(release).toHaveBeenCalledTimes(3);
});

// Exceed the input's 4 KiB cache so a complete metadata rescan costs real I/O.
it.each([100, 500])("reuses WebP frame positions while decoding %i frames for channel means", async count => {
    const bytes = animation(count), fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/in.webp", bytes);
    const read = vi.spyOn(fs, "read"), open = vi.spyOn(fs, "open"), release = vi.spyOn(fs, "release"), write = vi.spyOn(fs, "write");
    const charges: number[] = [];
    const result = await runIdentifyCli(["+ping", "-format", "%s %[fx:mean.r] %[fx:mean.g] %[fx:mean.b] %T\\n", "/in.webp"], {
        filesystem: fs, cwd: "/", inputBudget: { check(total) { charges.push(total); } }
    });
    expect(result).toEqual({ exitCode: 0, stderr: "", stdout: Array.from({ length: count }, (_, i) =>
        `${i} ${i % 2 ? "0 0 1 130" : "1 0 0 70"}\n`).join("") });
    // Metadata and pixel enumeration each traverse the input once, plus bounded probes.
    expect(read.mock.calls.reduce((sum, call) => sum + call[3], 0)).toBeLessThan(bytes.length * 3);
    expect(read.mock.calls.length).toBeLessThanOrEqual(Math.ceil(bytes.length / 4096) * 3 + 4);
    expect(charges).toEqual([bytes.length]);
    expect(open).toHaveBeenCalledOnce();
    expect(release).toHaveBeenCalledOnce();
    expect(write).not.toHaveBeenCalled();
    expect(bytes.equals(await readFuseFile(fs, "/in.webp"))).toBe(true);
});

// Expected colors and timing come from the independently authored red/blue pair.
it.each(["file", "stdin", "sequential"])("decodes retained WebP selectors from %s", async route => {
    const bytes = animation(100), fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/in.webp", bytes);
    if (route === "sequential") vi.spyOn(fs, "fileInfo").mockResolvedValue({ seekable: false });
    for (const frames of [[99], [99, 0, 42, 99], [4, 3, 2, 1]]) {
        const selector = frames.length === 4 && frames[0] === 4 ? "4-1" : frames.join(",");
        const result = await runIdentifyCli(["+ping", "-format", "%s %[fx:mean.r] %[fx:mean.b] %T\\n", `${route === "stdin" ? "webp:-" : "/in.webp"}[${selector}]`],
            { filesystem: fs, cwd: "/" }, route === "stdin" ? bytes : undefined);
        expect(result).toEqual({ exitCode: 0, stderr: "", stdout: frames.map((frame, i) =>
            `${i} ${frame % 2 ? "0 1 130" : "1 0 70"}\n`).join("") });
    }
});

it.each(["truncated", "canvas", "index"])("rejects a %s selected WebP frame after metadata admission", async fault => {
    const bytes = animation(100), fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    if (fault === "truncated") bytes.writeUInt32LE(80, 44 + 99 * 48 + 28);
    if (fault === "canvas") bytes[44 + 99 * 48 + 8] = 2;
    await writeFuseFile(fs, "/in.webp", bytes);
    const open = vi.spyOn(fs, "open"), release = vi.spyOn(fs, "release");
    const result = await runIdentifyCli(["+ping", "-format", "%[fx:mean.r]", `/in.webp[${fault === "index" ? 100 : 99}]`], { filesystem: fs, cwd: "/" });
    expect(result).toMatchObject({ exitCode: 1, stdout: "" });
    expect(result.stderr).toContain(fault === "canvas" ? "WebP frame exceeds canvas" : fault === "truncated" ? "Invalid WebP dimensions" : "invalid image index");
    expect(open).toHaveBeenCalledOnce();
    expect(release).toHaveBeenCalledOnce();
});

it.each(["partial", "error", "overread", "cancellation"])("preserves %s during pixels after the WebP metadata scan", async fault => {
    const bytes = animation(100), fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error("WebP pixel read failed");
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/in.webp", bytes);
    const original = fs.read.bind(fs), open = vi.spyOn(fs, "open"), release = vi.spyOn(fs, "release");
    const run = withIdentifyFiles({ filesystem: fs, cwd: "/" }, undefined, controller.signal, async read => {
        expect(await read("/in.webp", {}, false)).toHaveProperty("metadata.pages", 100);
        const reads = vi.spyOn(fs, "read").mockImplementation(async (ino, fh, offset, size, options) => {
            if (fault === "error") throw reason;
            if (fault === "overread") return new Uint8Array(size + 1);
            const result = await original(ino, fh, offset, fault === "partial" ? Math.min(size, 7) : size, options);
            if (fault === "cancellation") controller.abort(reason);
            return result;
        });
        // The final source page is still cached after admission; select an early frame to exercise I/O.
        const result = await read("/in.webp", { page: 1 }, false, async (_metadata, _size, pixels) => {
            const { image, storage } = await pixels();
            expect(await storage.read(image.position, 4)).toEqual(new Uint8Array([0, 0, 255, 255]));
            return "blue";
        });
        expect(reads).toHaveBeenCalled();
        return result;
    });
    if (fault === "partial") expect(await run).toHaveProperty("formatted", "blue");
    else if (fault === "overread") await expect(run).rejects.toMatchObject({ code: "EIO" });
    else await expect(run).rejects.toBe(reason);
    expect(open).toHaveBeenCalledOnce();
    expect(release).toHaveBeenCalledOnce();
});

it("honors changed raw, create and pixel-limit options after admitting WebP metadata", async () => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/in.webp", pair);
    await withIdentifyFiles({ filesystem: fs, cwd: "/" }, undefined, new AbortController().signal, async read => {
        expect(await read("/in.webp", {}, false)).toHaveProperty("metadata.format", "webp");
        const inspect = async (_metadata: unknown, _size: number, pixels: () => Promise<{ image: { format: string } }>) => (await pixels()).image.format;
        expect(await read("/in.webp", { raw: { width: 1, height: 1, channels: 3 } }, false, inspect)).toHaveProperty("formatted", "raw");
        expect(await read("/in.webp", { create: { width: 1, height: 1, channels: 3, background: "red" } }, false, inspect)).toHaveProperty("formatted", "raw");
        expect(await read("/in.webp", { page: 1, limitInputPixels: 1 }, false, inspect)).toHaveProperty("error.message", "Input image exceeds pixel limit (2x1 > 1)");
        expect(await read("/in.webp", { page: 1, limitInputPixels: 2 }, false, inspect)).toHaveProperty("formatted", "webp");
    });
});

it.each(["mutation", "budget"])("preserves %s checks for WebP pixel inspection", async mode => {
    const bytes = animation(100), fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/in.webp", bytes);
    const open = vi.spyOn(fs, "open"), release = vi.spyOn(fs, "release"), reason = new Error("input budget exceeded");
    let changed = false;
    const result = runIdentifyCli(["+ping", "/in.webp"], { filesystem: fs, cwd: "/",
        inputBudget: { check(total) { if (mode === "budget" && total > bytes.length - 1) throw reason; } },
        stdout: { async write() {
            if (mode === "mutation" && !changed) {
                changed = true;
                const replacement = Buffer.from(bytes); replacement[68] = replacement[68]! ^ 1;
                await writeFuseFile(fs, "/in.webp", replacement);
            }
        } }
    });
    if (mode === "mutation") await expect(result).rejects.toMatchObject({ code: "EAGAIN" });
    else await expect(result).rejects.toBe(reason);
    expect(open).toHaveBeenCalledTimes(mode === "mutation" ? 2 : 1);
    expect(release).toHaveBeenCalledTimes(open.mock.calls.length);
});
