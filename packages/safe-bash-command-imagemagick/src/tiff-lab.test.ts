import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast/portable";

import { runConvertCli, runConvertCliSync, runIdentifyCli, runIdentifyCliSync } from "./index.js";

// Independent uncompressed TIFF: Pillow LAB bytes are signed on disk.
function tiff(little: boolean): Uint8Array {
    const pixels = [127, 0, 0, 64, 12, 218, 190, 218, 32, 24, 17, 217, 114, 68, 52];
    const tags = [[256, 5], [257, 1], [258, 8], [259, 1], [262, 8], [273, 8], [277, 3], [278, 1], [279, 15]];
    const bytes = new Uint8Array(24 + 2 + tags.length * 12 + 4), view = new DataView(bytes.buffer);
    bytes.set(little ? [73, 73, 42, 0] : [77, 77, 0, 42]);
    view.setUint32(4, 24, little);
    bytes.set(pixels, 8);
    view.setUint16(24, tags.length, little);
    tags.forEach(([tag, value], i) => {
        const offset = 26 + i * 12;
        view.setUint16(offset, tag!, little);
        view.setUint16(offset + 2, 4, little);
        view.setUint32(offset + 4, 1, little);
        view.setUint32(offset + 8, value!, little);
    });
    return bytes;
}

for (const mode of ["sync", "buffered", "retained"] as const) {
    it.each([true, false])(`preserves CIELab working channels (${mode}, little=%s)`, async little => {
        const input = tiff(little), original = new TextEncoder().encode("KEEP");
        const files = new Map([["/in.tif", input], ["/out.tif", original]]);
        const filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        for (const [path, bytes] of files) await writeFuseFile(filesystem, path, bytes);
        const context = mode === "retained" ? { filesystem:filesystem, cwd: "/" } : files;
        const identifyArgs = ["-format", "%[colorspace]", "/in.tif"];
        const identified = mode === "sync" ? runIdentifyCliSync(identifyArgs, files) : await runIdentifyCli(identifyArgs, context);
        expect(identified).toMatchObject({ exitCode: 0, stderr: "", stdout: "CIELab" });
        const run = (args: string[]) => mode === "sync" ? runConvertCliSync(args, files) : runConvertCli(args, context);
        const reported = await run(["/in.tif", "-format", "%[pixel:p{1,0}]", "info:"]);
        expect(reported).toMatchObject({ exitCode: 0, stderr: "", stdout: "cielab(25.098,12,-37)" });
        // ImageMagick 7.1.2-35 Q16-HDRI reference, including out-of-gamut pixels.
        for (const [options, expected] of [
            [["-colorspace", "sRGB"], [118, 118, 118, 255, 30, 57, 116, 255, 131, 200, 123, 255, 0, 28, 80, 255, 211, 17, 20, 255]],
            [["-negate", "-colorspace", "sRGB"], [119, 119, 119, 255, 187, 189, 115, 255, 90, 36, 110, 255, 222, 235, 154, 255, 0, 224, 255, 255]],
            [["-colorspace", "sRGB", "-negate"], [137, 137, 137, 255, 225, 198, 139, 255, 124, 55, 132, 255, 255, 227, 175, 255, 44, 238, 235, 255]],
        ] as const) {
            expect(await run(["/in.tif", ...options, "-depth", "8", "/out.png"])).toMatchObject({ exitCode: 0, stderr: "" });
            const output = mode === "retained" ? await readFuseFile(filesystem, "/out.png") : files.get("/out.png")!;
            expect(Array.from(decodeImage(output).data)).toEqual(expected);
        }
        for (const output of ["/out.tif", "tiff:-"]) {
            const result = await run(["/in.tif", output]);
            expect(result.exitCode).toBe(1);
            expect(result.stderr).toContain("unsupported colorspace 'Lab'");
            expect(result.stdout).toBe("");
        }
        expect(mode === "retained" ? await readFuseFile(filesystem, "/out.tif") : files.get("/out.tif")).toEqual(original);
    });

    it.each([true, false])(`converts signed CIELab TIFF pixels to sRGB (${mode}, little=%s)`, async little => {
        const input = tiff(little), files = new Map([["/in.tif", input]]);
        const filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        await writeFuseFile(filesystem, "/in.tif", input);
        const args = ["/in.tif", "/out.png"];
        const result = mode === "sync" ? runConvertCliSync(args, files) : await runConvertCli(args, mode === "retained" ? { filesystem:filesystem, cwd: "/" } : files);
        expect(result).toMatchObject({ exitCode: 0, stderr: "" });
        const output = mode === "retained" ? await readFuseFile(filesystem, "/out.png") : files.get("/out.png")!;
        // ImageMagick 7.1.2-35 TIFF -> PNG reference: neutral and chromatic pixels.
        expect(Array.from(decodeImage(output).data)).toEqual([118, 118, 118, 255, 30, 57, 116, 255, 131, 200, 123, 255, 0, 28, 80, 255, 211, 17, 20, 255]);
    });
}
