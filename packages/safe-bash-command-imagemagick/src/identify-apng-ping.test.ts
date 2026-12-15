import { readFileSync } from "node:fs";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { expect, it, onTestFinished, vi } from "vitest";
import * as apng from "./apng-input.js";
import { withIdentifyFiles } from "./identify-file.js";
import { createIdentifyCommand, runIdentifyCli, runIdentifyCliSync } from "./index.js";

// libvips apng-16bit.png: partial 2x2 OVER frame at +1+1 on a 4x4 canvas.
const rgba16 = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAQAAAAEEAYAAAD5YUI9AAAACGFjVEwAAAACAAAAAPONk3AAAAAaZmNUTAAAAAAAAAAEAAAABAAAAAAAAAAAAAEACgAAV3ID4QAAABZJREFUeJxj+P+fAQgaGHDROCWopwAAlHon4UjXhIkAAAAaZmNUTAAAAAEAAAACAAAAAgAAAAEAAAABAAEACgABY9nSNgAAABlmZEFUAAAAAnicY2Bg+P+fgaGBAUGjCQAArJIJ+cRskYIAAAAASUVORK5CYII=", "base64");

it.each(["", "[0]", "[1,0,1]", "[-1]"])("reads APNG ping geometry without decoding pixels: %s", async selector => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/input.png", rgba16);
    const decode = vi.spyOn(apng, "readApng");
    onTestFinished(() => decode.mockRestore());
    const args = ["-ping", "-format", "%s %w %h %n %g %z %[channels];", `APNG:/input.png${selector}`];
    expect(await runIdentifyCli(args, { filesystem: fs, cwd: "/" })).toEqual(runIdentifyCliSync(args, new Map([["/input.png", rgba16]])));
    expect(decode).not.toHaveBeenCalled();
});

it.each(["", "[0]"])("reads the valid 1024x1024 APNG at default limits without scratch writes: %s", async selector => {
    // Independently decoded by Pillow and FFprobe: two full red/blue RGBA canvases.
    const bytes = readFileSync(new URL("./fixtures/apng-ping-1024-2.png", import.meta.url));
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/input.png", bytes);
    const write = vi.spyOn(fs, "write").mockRejectedValue(new Error("unexpected raster scratch write"));
    const open = vi.spyOn(fs, "open"), release = vi.spyOn(fs, "release");
    const argumentValues = createCommandArguments(["-ping", "-format", "%s %w %h %n\\n", `APNG:/input.png${selector}`]);
    let stdout = "", stderr = "";
    const result = await createIdentifyCommand().execute({
        command: "identify", args: argumentValues.args, argumentValues, fs, cwd: "/", env: {},
        signal: new AbortController().signal, stdin: (async function* () {})(),
        stdout: { async write(data) { stdout += new TextDecoder().decode(data); } },
        stderr: { async write(data) { stderr += new TextDecoder().decode(data); } }
    });
    expect({ ...result, stdout, stderr }).toEqual({ exitCode: 0, stdout: selector ? "0 1024 1024 1\n" : "0 1024 1024 2\n1 1024 1024 2\n", stderr: "" });
    expect(write).not.toHaveBeenCalled();
    expect(open).toHaveBeenCalledOnce();
    expect(release).toHaveBeenCalledOnce();
    expect(await readFuseFile(fs, "/input.png")).toEqual(new Uint8Array(bytes));
});

it.each(["-ping", "+ping"])("keeps real APNG pixels for pixel and statistics formats with %s", async mode => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/input.png", rgba16);
    const decode = vi.spyOn(apng, "readApng");
    onTestFinished(() => decode.mockRestore());
    const args = [mode, "-format", "%s %[pixel:p{1,1}] %[mean] %#;", "APNG:/input.png[1,0,1]"];
    const expected = runIdentifyCliSync(args, new Map([["/input.png", rgba16]]));
    expect(expected.exitCode).toBe(0);
    expect(await runIdentifyCli(args, { filesystem: fs, cwd: "/" })).toEqual(expected);
    expect(decode).toHaveBeenCalled();
});

// Pillow mode_palette_1bit_alpha.png has an IDAT default image before fcTL.
const palette = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAIAAAABAAQMAAADoGO08AAAABlBMVEUAAAAAAP+IZVZCAAAAAnRSTlP/gAgPs2oAAAAIYWNUTAAAAAIAAAABhIqj5gAAABJJREFUeJxjYBgFo2AUjALyAAAEQAAB+YUR9wAAABpmY1RMAAAAAAAAAIAAAABAAAAAAAAAAAAACgBkAAEmEi/gAAAAFmZkQVQAAAABeJxjYBgFo2AUjALyAAAEQAABa1DDIAAAABpmY1RMAAAAAgAAAIAAAABAAAAAAAAAAAAAZABkAAHthjUlAAAAG2ZkQVQAAAADeJxj+I8GGEYFRgVGBUYFiBMAAANI/C4zddOQAAAAAElFTkSuQmCC", "base64");

it.each(["file", "stdin", "sequential"])("preserves palette metadata and skips the nonanimated default image from %s", async route => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/input.png", palette);
    if (route === "sequential") vi.spyOn(fs, "fileInfo").mockResolvedValue({ seekable: false });
    const decode = vi.spyOn(apng, "readApng");
    onTestFinished(() => decode.mockRestore());
    const args = ["-ping", "-format", "%s %w %h %n %g %z %[channels];", `APNG:${route === "stdin" ? "-" : "/input.png"}[1,0,1]`];
    const charges: number[] = [];
    expect(await runIdentifyCli(args, { filesystem: fs, cwd: "/", inputBudget: { check(total) { charges.push(total); } } }, route === "stdin" ? palette : undefined))
        .toEqual(runIdentifyCliSync(args, new Map([["/input.png", palette]]), palette));
    expect(charges.at(-1)).toBe(palette.length);
    expect(decode).not.toHaveBeenCalled();
});

it("retains palette, 16-bit metadata and per-frame timing without pixel storage", async () => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    for (const [bytes, depth, bits, delay] of [[rgba16, "ushort", 16, 100], [palette, "uchar", 1, 1000]] as const) {
        await writeFuseFile(fs, "/input.png", bytes);
        await withIdentifyFiles({ filesystem: fs, cwd: "/" }, undefined, new AbortController().signal, async read => {
            const result = await read("APNG:/input.png", { page: 1 }, false, async metadata => {
                expect(metadata).toMatchObject({ depth, bitsPerSample: bits, channels: 4, hasAlpha: true, pages: 2 });
                if (bytes === palette) expect(metadata).toMatchObject({ isPalette: true, paletteSize: 2 });
                expect(await metadata.storedDelay!.at(1)).toBe(delay);
                return "metadata";
            });
            expect(result).toHaveProperty("formatted", "metadata");
        });
    }
});

it.each(["truncated", "late-sequence", "late-bounds", "frame-count", "encoding"])("validates %s APNG data even when selecting frame zero", async fault => {
    let bytes = Buffer.from(rgba16);
    if (fault === "truncated") bytes = bytes.subarray(0, -20);
    else if (fault === "encoding") bytes[24] = 3;
    else if (fault === "frame-count") bytes.writeUInt32BE(3, bytes.indexOf("acTL") + 4);
    else {
        const frame = bytes.indexOf("fcTL", bytes.indexOf("fcTL") + 4);
        bytes.writeUInt32BE(fault === "late-sequence" ? 99 : 4, frame + (fault === "late-sequence" ? 4 : 16));
    }
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/input.png", bytes);
    const open = vi.spyOn(fs, "open"), release = vi.spyOn(fs, "release");
    const result = await runIdentifyCli(["-ping", "-format", "%s %w %h %n", "APNG:/input.png[0]"], { filesystem: fs, cwd: "/" });
    expect(result).toMatchObject({ exitCode: 1, stdout: "" });
    expect(open).toHaveBeenCalledOnce();
    expect(release).toHaveBeenCalledOnce();
});

it.each(["read", "output", "revision", "budget"])("preserves APNG %s checks and releases the input", async phase => {
    const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error("stop APNG inspection");
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/input.png", rgba16);
    const open = vi.spyOn(fs, "open"), release = vi.spyOn(fs, "release");
    if (phase === "read") {
        const read = fs.read.bind(fs);
        vi.spyOn(fs, "read").mockImplementation(async (...args) => {
            const bytes = await read(...args);
            controller.abort(reason);
            return bytes;
        });
    }
    let changed = false;
    const result = runIdentifyCli(["-ping", "APNG:/input.png"], { filesystem: fs, cwd: "/",
        inputBudget: { check() { if (phase === "budget") throw reason; } },
        stdout: { async write() {
            if (phase === "output") controller.abort(reason);
            if (phase === "revision" && !changed) { changed = true; await writeFuseFile(fs, "/input.png", palette); }
        } }
    }, undefined, controller.signal);
    if (phase === "revision") await expect(result).rejects.toMatchObject({ code: "EAGAIN" });
    else await expect(result).rejects.toBe(reason);
    expect(open).toHaveBeenCalledTimes(phase === "revision" ? 2 : 1);
    expect(release.mock.calls.length).toBe(open.mock.calls.length);
});

it("honors pixel limits and still decodes APNG inline transforms", async () => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/input.png", rgba16);
    await withIdentifyFiles({ filesystem: fs, cwd: "/" }, undefined, new AbortController().signal, async read => {
        expect(await read("APNG:/input.png", { page: 1, limitInputPixels: 4 }, false))
            .toHaveProperty("error.message", "Input image exceeds pixel limit (4x4 > 4)");
    });
    const args = ["+ping", "-format", "%s %w %h %[pixel:p{0,0}];", "APNG:/input.png[2x2+1+1]"];
    const expected = runIdentifyCliSync(args, new Map([["/input.png", rgba16]]));
    expect(expected.exitCode).toBe(0);
    expect(await runIdentifyCli(args, { filesystem: fs, cwd: "/" })).toEqual(expected);
});
