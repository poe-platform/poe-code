import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";
import { parseAllDocuments } from "yaml";

import { runMagickCli, runMagickCliSync } from "./index.js";
import { imageDescription } from "./json-output.js";
import densityReference from "./fixtures/json-density.json" with { type: "json" };

const input = Buffer.from("50360a3320320a3235350a000a141e28323c46505a646e78828c96a0aa", "hex");

for (const retained of [false, true]) for (const format of ["json", "yaml"]) {
    it(`reports source filesize and current pixel count (${format}, retained=${retained})`, async () => {
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        const files = new Map([["/in.ppm", new Uint8Array(input)]]);
        await writeFuseFile(fs, "/in.ppm", input);
        let reserved = 0;
        const access = { filesystem: fs, cwd: "/", memoryBudget: {
            reserve(bytes: number) { reserved += bytes; return () => { reserved -= bytes; }; }
        } };
        for (let repeat = 0; repeat < 2; repeat++) {
            const args = ["(", "/in.ppm", ")", "(", "/in.ppm", "-crop", "2x1+1+1", ")", "(", "-size", "3x2", "xc:red", ")", "-write", `${format}:/report`, `${format}:-`];
            const result = retained ? await runMagickCli(args, access) : runMagickCliSync(args, files);
            expect(result.exitCode, result.stderr).toBe(0);
            expect(result.stderr).toBe("");
            expect(reserved).toBe(0);
            const report = retained ? await readFuseFile(fs, "/report") : files.get("/report");
            for (const text of [result.stdout, new TextDecoder().decode(report)]) {
                const descriptions = format === "json" ? JSON.parse(text) : parseAllDocuments(text).map(document => document.toJSON());
                // Recorded ImageMagick 7.1.2-35 Q16-HDRI output.
                expect(descriptions).toHaveLength(3);
                expect(descriptions).toMatchObject([
                    { image: { ...densityReference[2]!.image, filesize: "29B", numberPixels: "6" } },
                    { image: { filesize: "29B", numberPixels: "2", geometry: { width: 2, height: 1, x: 0, y: 0 } } },
                    { image: { filesize: "0B", numberPixels: "6", geometry: { width: 3, height: 2, x: 0, y: 0 } } }
                ]);
            }
            expect(retained ? await readFuseFile(fs, "/in.ppm") : files.get("/in.ppm")).toEqual(new Uint8Array(input));
        }
    });

    it.each([
        { precision: "6", filesize: "3716B", numberPixels: "1234" },
        { precision: "3", filesize: "3.72KB", numberPixels: "1.23K" },
        { precision: "2", filesize: "3.7KB", numberPixels: "1.2K" }
    ])(`formats sizes with precision $precision (${format}, retained=${retained})`, async ({ precision, filesize, numberPixels }) => {
        // Recorded ImageMagick 7.1.2-36 Q16-HDRI output.
        const ppm = new Uint8Array([...new TextEncoder().encode("P6\n1234 1\n255\n"), ...new Uint8Array(1234 * 3)]);
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        await writeFuseFile(fs, "/in.ppm", ppm);
        const args = ["/in.ppm", "-precision", precision, `${format}:-`];
        const result = retained ? await runMagickCli(args, { filesystem: fs, cwd: "/" }) : runMagickCliSync(args, new Map([["/in.ppm", ppm]]));
        expect(result.exitCode, result.stderr).toBe(0);
        const descriptions = format === "json" ? JSON.parse(result.stdout) : parseAllDocuments(result.stdout).map(document => document.toJSON());
        expect(descriptions).toMatchObject([{ image: { filesize, numberPixels } }]);
    });
}

it.each([
    { width: 999999, numberPixels: "999999" },
    { width: 1000000, numberPixels: "1M" }
])("formats large pixel counts from metadata alone ($width)", ({ width, numberPixels }) => {
    const description = imageDescription({ width, height: 1, format: "ppm", space: "srgb", depth: "uchar" }, {}, {}, { scene: 0, scenes: 1, delay: 0, iterations: 0 });
    expect(JSON.parse(description).image).toMatchObject({ filesize: "0B", numberPixels });
});
