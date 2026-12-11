import { readFileSync } from "node:fs";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runConvertCli } from "./index.js";

for (const retained of [false, true]) {
    it(`preserves grayscale TIFF channels from truecolor PNG, retained=${retained}`, async () => {
        const input = readFileSync(new URL("./fixtures/colorspace-red-blue.png", import.meta.url));
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        const files = new Map<string, Uint8Array>([["in.png", input]]);
        await writeFuseFile(fs, "/in.png", input);
        const result = await runConvertCli(["in.png", "-colorspace", "Gray", "out.tiff"], retained ? { filesystem: fs, cwd: "/" } : files);
        expect(result.exitCode).toBe(0);
        const output = retained ? await readFuseFile(fs, "/out.tiff") : files.get("out.tiff")!;
        const image = decodeImage(output);
        expect(image).toMatchObject({ width: 2, height: 1, space: "b-w", channels: 1 });
        expect(Array.from(image.data)).toEqual([54, 54, 54, 255, 18, 18, 18, 255]);
    });
}

// Native ImageMagick: magick -size 1x1 xc:<color> -colorspace gray -depth 8 rgba:-
for (const retained of [false, true]) {
    for (const [option, space] of [["-colorspace", "gray"], ["-grayscale", "Rec709Luma"], ["-grayscale", "Rec601Luma"]] as const) {
        it.each([
            ["#ff0000", 54, 255, 76],
            ["#00ff00", 182, 255, 150],
            ["#0000ff", 18, 255, 29],
            ["#356acb80", 102, 128, 101]
        ] as const)(`matches native ${space} for %s, retained=${retained}`, async (color, gray709, alpha, gray601) => {
            const gray = space === "Rec601Luma" ? gray601 : gray709;
            const fs = createMemoryFuseFileSystem();
            onTestFinished(() => fs.destroy());
            const files = new Map<string, Uint8Array>();
            const filesystem = new Proxy(fs, { get(target, key) {
                if (key === "readFile" || key === "writeFile") return () => { throw new Error("whole-file conversion forbidden"); };
                const value = Reflect.get(target, key, target);
                return typeof value === "function" ? value.bind(target) : value;
            } });
            const result = await runConvertCli(["-size", "1x1", `xc:${color}`, option, space, "-depth", "8", "out.png"], retained ? { filesystem, cwd: "/" } : files);
            expect(result.exitCode).toBe(0);
            const output = retained ? await readFuseFile(fs, "/out.png") : files.get("out.png")!;
            expect([...decodeImage(output).data]).toEqual([gray, gray, gray, alpha]);
        });
    }
}
