import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile, readFuseDirectory } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast/portable";

import { createCommandArguments } from "safe-bash-contracts/command";
import { createMagickCommand, createIdentifyCommand, runConvertCli, runConvertCliSync, runIdentifyCli, runIdentifyCliSync } from "./index.js";

// Classic TIFF: one uncompressed strip, with separate 16-bit R/G/B ColorMap planes.
function paletteTiff(bits: number, little: boolean) {
    const entries = 10, colors = 2 ** bits, paletteOffset = 8 + 2 + entries * 12 + 4;
    const pixelsOffset = paletteOffset + colors * 6;
    const bytes = new Uint8Array(pixelsOffset + Math.ceil(3 * bits / 8));
    const view = new DataView(bytes.buffer);
    bytes.set(little ? [73, 73] : [77, 77]);
    view.setUint16(2, 42, little);
    view.setUint32(4, 8, little);
    view.setUint16(8, entries, little);
    const tags = [[256, 4, 1, 3], [257, 4, 1, 1], [258, 3, 1, bits], [259, 3, 1, 1], [262, 3, 1, 3], [273, 4, 1, pixelsOffset], [277, 3, 1, 1], [278, 4, 1, 1], [279, 4, 1, Math.ceil(3 * bits / 8)], [320, 3, colors * 3, paletteOffset]];
    tags.forEach(([tag, type, count, value], index) => {
        const at = 10 + index * 12;
        view.setUint16(at, tag!, little);
        view.setUint16(at + 2, type!, little);
        view.setUint32(at + 4, count!, little);
        if (type === 3 && count === 1) view.setUint16(at + 8, value!, little);
        else view.setUint32(at + 8, value!, little);
    });
    const indices = [0, 1, colors - 1];
    const rgb = [[65535, 0, 8224], [0, 65535, 0], [32639, 8224, 65535]];
    indices.forEach((index, pixel) => {
        for (let channel = 0; channel < 3; channel++) view.setUint16(paletteOffset + (channel * colors + index) * 2, rgb[pixel]![channel]!, little);
        if (bits === 16) view.setUint16(pixelsOffset + pixel * 2, index, little);
        else if (bits === 4) bytes[pixelsOffset + (pixel >>> 1)]! |= index << (pixel % 2 === 0 ? 4 : 0);
        else bytes[pixelsOffset + pixel] = index;
    });
    return bytes;
}

for (const bits of [8, 16]) for (const little of [true, false]) {
    it(`reports RGB metadata and preserves palette precision (${bits}, ${little})`, () => {
        const image = decodeImage(paletteTiff(bits, little));
        expect(image).toMatchObject({ channels: 3, hasAlpha: false, space: bits === 16 ? "rgb16" : "srgb" });
        if (bits === 16) expect(Array.from(image.data16!)).toEqual([65535, 0, 8224, 65535, 0, 65535, 0, 65535, 32639, 8224, 65535, 65535]);
    });
    it.each(["sync", "buffered", "retained"] as const)(`looks up ${bits}-bit TIFF palette colors (${little ? "LE" : "BE"}, %s)`, async mode => {
        const input = paletteTiff(bits, little);
        const files = new Map<string, Uint8Array>([["/in.tif", input]]);
        const filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        await writeFuseFile(filesystem, "/in.tif", input);
        const args = ["/in.tif", "/out.png"];
        const result = mode === "sync" ? runConvertCliSync(args, files) : await runConvertCli(args, mode === "retained" ? { filesystem:filesystem, cwd: "/" } : files);
        expect(result).toMatchObject({ exitCode: 0, stderr: "" });
        const output = mode === "retained" ? await readFuseFile(filesystem, "/out.png") : files.get("/out.png")!;
        expect(Array.from(decodeImage(output).data)).toEqual([255, 0, 32, 255, 0, 255, 0, 255, 127, 32, 255, 255]);
    });
}

for (const mode of ["sync", "retained"] as const) {
    it(`reports palette TIFF ping statistics without scanning pixels (${mode})`, async () => {
        const input = paletteTiff(8, true), files = new Map([["/input.tif", input]]);
        const filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        await writeFuseFile(filesystem, "/input.tif", input);
        const args = ["-ping", "-format", "%k|%[min]|%[max]|%[type]", "/input.tif"];
        const result = mode === "sync" ? runIdentifyCliSync(args, files) : await runIdentifyCli(args, { filesystem:filesystem, cwd: "/" });
        expect(result).toEqual({ exitCode: 0, stderr: "", stdout: "0|1.79769e+308|-1.79769e+308|Palette" });
    });
}

for (const mode of ["magick", "identify", "sync", "buffered", "retained"] as const) {
    for (const bits of [4, 8]) for (const depth of [1, 8, 16]) for (const invalid of [false, true]) {
        it(`reads ${depth}-bit ColorMap precision without pixels (${mode}, indices=${bits}, invalid=${invalid})`, async () => {
            const input = paletteTiff(bits, true), view = new DataView(input.buffer);
            for (let index = 0; index < 3 * 2 ** bits; index++) {
                const at = 134 + index * 2, value = index === 2 * 2 ** bits ? 8225 : view.getUint16(at, true);
                view.setUint16(at, depth === 1 ? value < 32768 ? 0 : 65535 : depth === 8 ? Math.round(value / 257) * 257 : value, true);
            }
            if (invalid) view.setUint32(78, input.length + 100, true);
            const before = input.slice();
            for (const options of [["-ping"], ["-ping", "+ping"]]) {
                const files = new Map([["/input.tif", input]]), fs = createMemoryFuseFileSystem();
                onTestFinished(() => fs.destroy());
                await writeFuseFile(fs, "/input.tif", input);
                const ping = options.length === 1;
                const args = [...options, "-format", ping ? "%z|%[bit-depth]|%k|%[min]|%[max]|%[mean]|%[type]" : "%z|%[bit-depth]", "/input.tif"];
                const argumentValues = createCommandArguments(mode === "magick" ? ["identify", ...args] : args);
                let stdout = "", stderr = "";
                const result = mode === "magick" || mode === "identify" ? {
                    ...await (mode === "magick" ? createMagickCommand() : createIdentifyCommand()).execute({
                        command: mode, args: argumentValues.args, argumentValues, fs:fs, cwd: "/", env: {},
                        signal: new AbortController().signal, stdin: (async function* () {})(),
                        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
                        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
                    }), stdout, stderr
                } : mode === "sync" ? runIdentifyCliSync(args, files)
                    : await runIdentifyCli(args, mode === "buffered" ? files : { filesystem: fs, cwd: "/" });
                if (invalid && !ping) {
                    expect(result.exitCode).toBe(1);
                    expect(result.stderr).toContain("Truncated TIFF strip or tile range");
                } else expect(result).toEqual({ exitCode: 0, stderr: "", stdout: `${bits}|${depth}${ping ? "|0|1.79769e+308|-1.79769e+308|0|Palette" : ""}` });
                expect(input).toEqual(before);
                expect(await readFuseFile(fs, "/input.tif")).toEqual(before);
                expect((await readFuseDirectory(fs, "/")).map(entry => ({ name: new TextDecoder().decode(entry.name), type: entry.type })).sort((a, b) => a.name.localeCompare(b.name))).toEqual([{ name: "input.tif", type: "file" }]);
            }
        });
    }
}
