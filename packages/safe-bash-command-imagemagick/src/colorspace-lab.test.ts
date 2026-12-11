import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import { encodeImage, decodeImage } from "@poe-code/image-ast/portable";

import { runConvertCli } from "./index.js";

const input = encodeImage({ width: 2, height: 1, data: new Uint8Array([255, 0, 0, 255, 0, 0, 255, 255]), format: "png", space: "srgb", channels: 3, depth: "uchar", density: 72, hasAlpha: false }, { format: "png" }).data;

for (const retained of [false, true]) {
    it.each(["Lab", "lab", "LAB"])(`rejects %s from truecolor PNG without changing TIFF, retained=${retained}`, async space => {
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
            expect(result.exitCode).toBe(1);
            expect(result.stderr).toContain("unsupported colorspace 'Lab'");
            expect(result.stdout).toBe("");
        }
        expect(retained ? await readFuseFile(fs, "/out.tiff") : files.get("out.tiff")).toEqual(original);
    });
}
