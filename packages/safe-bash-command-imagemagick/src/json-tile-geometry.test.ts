import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";
import { parseAllDocuments } from "yaml";

import { runMagickCli, runMagickCliSync } from "./index.js";
import reference from "./fixtures/json-tile-geometry.json" with { type: "json" };

// Recorded ImageMagick 7.1.2-35 Q16-HDRI output, including unsized XC and PPM controls.
const input = new Uint8Array([...new TextEncoder().encode("P6\n3 2\n255\n"), ...Array.from({ length: 18 }, (_, index) => index * 10)]);

for (const retained of [false, true]) for (const format of ["json", "yaml"]) {
    it(`reports explicit XC tile geometry (${format}, retained=${retained})`, async () => {
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        const files = new Map([["/in.ppm", input.slice()]]);
        await writeFuseFile(fs, "/in.ppm", input);
        let reserved = 0;
        const access = { filesystem: fs, cwd: "/", memoryBudget: {
            reserve(bytes: number) { reserved += bytes; return () => { reserved -= bytes; }; }
        } };
        const args = [...reference.flatMap(({ args }) => ["(", "+size", ...args, ")"]), "-write", `${format}:/report`, `${format}:-`];
        for (let repeat = 0; repeat < 2; repeat++) {
            const result = retained ? await runMagickCli(args, access) : runMagickCliSync(args, files);
            expect(result.exitCode, result.stderr).toBe(0);
            expect(result.stderr).toBe("");
            expect(reserved).toBe(0);
            const report = retained ? await readFuseFile(fs, "/report") : files.get("/report");
            for (const text of [result.stdout, new TextDecoder().decode(report)]) {
                const descriptions = format === "json" ? JSON.parse(text) : parseAllDocuments(text).map(document => document.toJSON());
                const expected = reference.flatMap(({ images }) => images);
                expect(descriptions).toHaveLength(expected.length);
                for (const [index, image] of expected.entries()) {
                    expect(descriptions[index].image).toMatchObject(image);
                    if (!("tileGeometry" in image)) expect(descriptions[index].image).not.toHaveProperty("tileGeometry");
                }
            }
            expect(retained ? await readFuseFile(fs, "/in.ppm") : files.get("/in.ppm")).toEqual(input);
        }
    });

    it(`preserves the original tile after resize and later size settings (${format}, retained=${retained})`, async () => {
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        const args = ["-size", "3x2", "xc:red", "-resize", "1x1", "-size", "4x5", `${format}:-`];
        const result = retained ? await runMagickCli(args, { filesystem: fs, cwd: "/" }) : runMagickCliSync(args, new Map());
        expect(result.exitCode, result.stderr).toBe(0);
        const descriptions = format === "json" ? JSON.parse(result.stdout) : parseAllDocuments(result.stdout).map(document => document.toJSON());
        expect(descriptions).toMatchObject([{ image: {
            geometry: { width: 1, height: 1, x: 0, y: 0 },
            tileGeometry: { width: 3, height: 2, x: 0, y: 0 }
        } }]);
    });
}
