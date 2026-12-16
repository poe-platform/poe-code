import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import { encodeImage, decodeImage } from "@poe-code/image-ast/portable";

import { runConvertCli } from "./index.js";

const input = encodeImage({ width: 2, height: 1, data: new Uint8Array([255, 0, 0, 255, 0, 0, 255, 255]), format: "png", space: "srgb", channels: 3, depth: "uchar", density: 72, hasAlpha: false }, { format: "png" }).data;

for (const retained of [false, true]) {
    it.each(["Lab", "lab", "LAB"])(`writes %s from truecolor PNG to TIFF, retained=${retained}`, async space => {
        const decoded = decodeImage(input);
        expect(decoded.channels).toBe(3);
        expect(decoded.space).toBe("srgb");
        expect([...decoded.data]).toEqual([255, 0, 0, 255, 0, 0, 255, 255]);
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        const original = new Uint8Array([1, 2, 3]);
        const files = new Map<string, Uint8Array>([["out.tiff", original]]);
        await writeFuseFile(fs, "/out.tiff", original);
        const context = retained ? { filesystem: fs, cwd: "/" } : files;
        for (const output of ["out.tiff", "tiff:-"]) {
            const result = await runConvertCli(["png:-", "-colorspace", space, output], context, input);
            expect(result).toMatchObject({ exitCode: 0, stderr: "", stdout: "" });
            const bytes = output === "tiff:-" ? result.stdoutBytes!
                : retained ? await readFuseFile(fs, "/out.tiff") : files.get("out.tiff")!;
            const image = decodeImage(bytes);
            expect(image).toMatchObject({ magickColorspace: "CIELab", channels: 3, hasAlpha: false });
            // Recorded ImageMagick 7.1.2-35 TIFF samples for red and blue.
            expect(image.hueSamples).toEqual(Float64Array.of(
                136 / 255, 0.5 + 80 / 255, 0.5 + 67 / 255, 1,
                82 / 255, 0.5 + 79 / 255, 0.5 - 108 / 255, 1,
            ));
        }
        expect(retained ? await readFuseFile(fs, "/out.tiff") : files.get("out.tiff")).not.toEqual(original);
    });
}
