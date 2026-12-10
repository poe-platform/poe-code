import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import {readFileSync} from "node:fs";
import { onTestFinished, expect, it } from "vitest";
import {decodeImage} from "@poe-code/image-ast";

import {runConvertCli, runIdentifyCli} from "./index.js";

for (const retained of [false, true]) {
    it(`identifies and converts packed grayscale TIFF, retained=${retained}`, async () => {
        const input = readFileSync(new URL("../../image-ast/src/fixtures/tiff/hopper2I.tif", import.meta.url));
        const filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        const files = new Map<string, Uint8Array>([["/in.tif", input]]);
        await writeFuseFile(filesystem, "/in.tif", input);
        const io = retained ? {filesystem:filesystem, cwd: "/"} : files;
        const identified = await runIdentifyCli(["-format", "%m %wx%h %z %[colorspace] %k", "/in.tif"], io);
        expect(identified.exitCode, identified.stderr).toBe(0);
        expect(identified.stdout).toBe("TIFF 128x128 2 Gray 4");
        const expected = Array.from(input.subarray(8, 4104)).flatMap(byte => [6, 4, 2, 0].flatMap(shift => {
            const gray = 255 - ((byte >>> shift) & 3) * 85;
            return [gray, gray, gray, 255];
        }));
        for (const options of [[], ["-auto-level"]]) {
            const result = await runConvertCli(["/in.tif", ...options, "/out.png"], io);
            expect(result.exitCode, result.stderr).toBe(0);
            const output = retained ? await readFuseFile(filesystem, "/out.png") : files.get("/out.png")!;
            expect(Array.from(decodeImage(output).data)).toEqual(expected);
        }
    });
}
