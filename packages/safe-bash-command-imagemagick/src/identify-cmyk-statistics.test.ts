import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { onTestFinished, expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast/portable";

import { runMagickCli, runMagickCliSync } from "./index.js";
import fixtures from "./identify-cmyk-statistics-fixtures.json" with { type: "json" };

// Apache PDFBox (Apache-2.0), pdfbox/src/test/resources/org/apache/pdfbox/
// pdmodel/graphics/image/jpegcmyk.jpg at 289a0b2c5bb15f5657ec8caa12da34532bf72cb9.
// Statistics, signatures and converted pixel hashes: ImageMagick 7 Q16-HDRI.
const jpeg = new Uint8Array(readFileSync(new URL("./fixtures/pdfbox-cmyk.jpg", import.meta.url)));
const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

for (const mode of ["sync", "buffered", "retained"] as const) {
    async function setup() {
        const files = new Map([["/input.jpg", jpeg], ["/alpha.raw", Uint8Array.from(fixtures.alpha.pixels)], ["/alpha16.raw", Uint8Array.from(fixtures.alpha16.pixels)]]);
        const filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        for (const [path, bytes] of files) await writeFuseFile(filesystem, path, bytes);
        return {
            run: (args: string[]) => mode === "sync" ? runMagickCliSync(args, files)
                : runMagickCli(args, mode === "buffered" ? files : { filesystem:filesystem, cwd: "/" }),
            read: async (path: string) => mode === "retained" ? readFuseFile(filesystem, path) : files.get(path)!
        };
    }

    it(`${mode}: reports original CMYK JPEG channels, overall statistics and signature`, async () => {
        expect(sha256(jpeg)).toBe("9bf1b7162f6175e27fc079003d9b3c32fb391a11e7e32f33a726e5a87ce1de90");
        const { run } = await setup();
        for (const args of [["identify", "-verbose", "/input.jpg"], ["/input.jpg", "-verbose", "-identify", "null:"], ["/input.jpg", "-verbose", "info:"]]) {
            const result = await run(args);
            expect(result).toMatchObject({ exitCode: 0, stderr: "" });
            expect(result.stdout).toContain(fixtures.jpeg.statistics.trimEnd());
            expect(result.stdout).toContain(`signature: ${fixtures.jpeg.metrics.split(" ").at(-1)}`);
        }
        expect(await run(["identify", "-format", "%[mean] %[standard-deviation] %#", "/input.jpg"]))
            .toEqual({ exitCode: 0, stderr: "", stdout: fixtures.jpeg.metrics });
    });

    it.each([8, 16])(`${mode}: distinguishes black from alpha in %s-bit statistics and signature ordering`, async (depth) => {
        const { run } = await setup();
        const fixture = depth === 16 ? fixtures.alpha16 : fixtures.alpha;
        const input = ["-size", "2x1", "-depth", String(depth), "-endian", "LSB", depth === 16 ? "cmyka:/alpha16.raw" : "cmyka:/alpha.raw"];
        const verbose = await run([...input, "-verbose", "info:"]);
        expect(verbose).toMatchObject({ exitCode: 0, stderr: "" });
        expect(verbose.stdout).toContain(fixture.statistics.trimEnd());
        expect(await run([...input, "-format", "%#", "info:"]))
            .toEqual({ exitCode: 0, stderr: "", stdout: fixture.signature });
    });

    it(`${mode}: preserves native RGB conversion and resized sRGB pixels`, async () => {
        const { run, read } = await setup();
        for (const resized of [false, true]) {
            expect(await run(["/input.jpg", ...(resized ? ["-resize", "50%", "-colorspace", "sRGB"] : []), "/output.png"]))
                .toEqual({ exitCode: 0, stderr: "", stdout: "" });
            expect(sha256(decodeImage(await read("/output.png")).data))
                .toBe(resized ? fixtures.jpeg.resizedPixelsSha256 : fixtures.jpeg.rgbPixelsSha256);
            if (!resized) {
                expect(await run(["identify", "-format", "%#", "/output.png"]))
                    .toEqual({ exitCode: 0, stderr: "", stdout: fixtures.jpeg.rgbSignature });
                expect(fixtures.jpeg.metrics).not.toContain(fixtures.jpeg.rgbSignature);
            }
        }
        expect(await read("/input.jpg")).toEqual(jpeg);
    });
}
