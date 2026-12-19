import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { encodeImage, decodeImage } from "@poe-code/image-ast/portable";
import { expect, it, onTestFinished } from "vitest";
import { runIdentifyCli } from "./index.js";

// Recorded ImageMagick 7.1.2-37 Q8 results: raw coders retain their names.
const coders = [
    ["gray", 1], ["graya", 2], ["rgb", 3], ["bgr", 3], ["ycbcr", 3],
    ["rgba", 4], ["rgbo", 4], ["bgra", 4], ["bgro", 4], ["cmyk", 4],
    ["ycbcra", 4], ["cmyka", 5]
] as const;

for (const retained of [false, true]) {
    it.each(coders)(`identify preserves %s format with retained=${retained}`, async (coder, channels) => {
        const bytes = Uint8Array.from({ length: 32 * channels }, (_, i) => (13 + 7 * i) % 256);
        const path = `sample.${coder}`;
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        await writeFuseFile(fs, `/${path}`, bytes);
        const files = retained ? { filesystem: fs, cwd: "/" } : new Map([[path, bytes]]);
        for (const input of [path, `${coder}:${path}`]) for (const ping of [[], ["-ping"]]) {
            const result = await runIdentifyCli([...ping, "-format", "%m %w %h;%[magick]", "-size", "8x4", "-depth", "8", input], files);
            expect(result).toEqual({ exitCode: 0, stdout: `${coder.toUpperCase()} 8 4;${coder.toUpperCase()}`, stderr: "" });
        }
    });

    it.each(["pbm", "pgm", "ppm", "pam", "miff"] as const)(`identify preserves genuine %s format with retained=${retained}`, async format => {
        const image = decodeImage(undefined, { create: { width: 8, height: 4, channels: 4, background: "red" } });
        const bytes = encodeImage(image, { format }).data;
        const path = `sample.${format}`;
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        await writeFuseFile(fs, `/${path}`, bytes);
        const files = retained ? { filesystem: fs, cwd: "/" } : new Map([[path, bytes]]);
        expect(await runIdentifyCli(["-format", "%m %w %h;%[magick]", path], files))
            .toEqual({ exitCode: 0, stdout: `${format.toUpperCase()} 8 4;${format.toUpperCase()}`, stderr: "" });
    });
}
