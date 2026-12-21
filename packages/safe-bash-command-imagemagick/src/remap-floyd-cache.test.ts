import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";
import fixtures from "./fixtures/remap-floyd-cache.json" with { type: "json" };
import { runConvertCli, runMagickCli } from "./index.js";

const inputs = new Map(Object.entries(fixtures.inputs).map(([name, bytes]) => [name, Buffer.from(bytes, "base64")]));
const palettes = new Map(Object.entries(fixtures.palettes).map(([name, bytes]) => [name, Buffer.from(bytes, "base64")]));

// RGB8 PAM inputs, RGB16 palettes and lossless palette indices recorded from ImageMagick 7.1.2-35 Q16-HDRI.
for (const retained of [false, true]) {
    it.each(fixtures.cases)(`${retained ? "retained" : "map"}: matches recorded $dither cache assignments for $size/$palette`, async ({ size, palette, dither, indices }) => {
        const input = inputs.get(size)!;
        const paletteBytes = palettes.get(palette)!;
        const colors = paletteBytes.subarray(paletteBytes.indexOf("ENDHDR\n") + 7);
        const recorded = Buffer.from(indices, "base64");
        const expected = Buffer.alloc(recorded.length * 8);
        for (let pixel = 0; pixel < recorded.length; pixel++) {
            const closest = recorded[pixel]!;
            colors.copy(expected, pixel * 8, closest * 6, closest * 6 + 6);
            expected.writeUInt16BE(65535, pixel * 8 + 6);
        }
        const files = new Map<string, Uint8Array>([["/f0.pam", input], ["/palette.pam", paletteBytes]]);
        const argv = ["/f0.pam", "-dither", dither, "-remap", "/palette.pam", "-depth", "16", "-endian", "MSB", "-write", "RGBA:/out.raw", "-format", "%w %h", "info:/out.meta"];
        let actual: Uint8Array, dimensions: Uint8Array;
        if (retained) {
            const filesystem = createMemoryFuseFileSystem();
            onTestFinished(() => filesystem.destroy());
            for (const [path, bytes] of files) await writeFuseFile(filesystem, path, bytes);
            const result = await runMagickCli(argv, { filesystem, cwd: "/" });
            expect(result.stderr).toBe("");
            expect(result.exitCode).toBe(0);
            actual = await readFuseFile(filesystem, "/out.raw");
            dimensions = await readFuseFile(filesystem, "/out.meta");
        } else {
            const result = await runConvertCli(argv, files);
            expect(result.stderr).toBe("");
            expect(result.exitCode).toBe(0);
            actual = files.get("/out.raw")!;
            dimensions = files.get("/out.meta")!;
        }
        expect(new TextDecoder().decode(dimensions)).toBe(size.replace("x", " "));
        expect(Buffer.from(actual).equals(expected)).toBe(true);
    });
}
