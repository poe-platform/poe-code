import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";
import { parseAllDocuments } from "yaml";

import { runMagickCli, runMagickCliSync } from "./index.js";
import densityReference from "./fixtures/json-density.json" with { type: "json" };

const input = Buffer.from("50360a3320320a3235350a000a141e28323c46505a646e78828c96a0aa", "hex");

for (const retained of [false, true]) for (const format of ["json", "yaml"]) {
    it(`reports compose in frame order (${format}, retained=${retained})`, async () => {
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        const files = new Map([["/in.ppm", new Uint8Array(input)]]);
        await writeFuseFile(fs, "/in.ppm", input);
        let reserved = 0;
        const access = { filesystem: fs, cwd: "/", memoryBudget: {
            reserve(bytes: number) { reserved += bytes; return () => { reserved -= bytes; }; }
        } };
        for (let repeat = 0; repeat < 2; repeat++) {
            const args = ["-respect-parentheses", "(", "xc:red", "-compose", "Multiply", ")", "(", "/in.ppm", ")", "(", "xc:blue", "-compose", "sCrEeN", ")", "(", "xc:red", "-compose", "Multiply", "+compose", ")", "-write", `${format}:/report`, `${format}:-`];
            const result = retained ? await runMagickCli(args, access) : runMagickCliSync(args, files);
            expect(result.exitCode, result.stderr).toBe(0);
            expect(result.stderr).toBe("");
            expect(reserved).toBe(0);
            const report = retained ? await readFuseFile(fs, "/report") : files.get("/report");
            for (const text of [result.stdout, new TextDecoder().decode(report)]) {
                const descriptions = format === "json" ? JSON.parse(text) : parseAllDocuments(text).map(document => document.toJSON());
                // ImageMagick 7.1.2-35 Q16-HDRI reports xc:red -compose Multiply as Multiply.
                expect(descriptions).toHaveLength(4);
                expect(descriptions).toMatchObject([
                    { image: { compose: "Multiply", geometry: { width: 1, height: 1, x: 0, y: 0 }, channelStatistics: {
                        red: { min: 65535, max: 65535, mean: 65535 }, green: { min: 0, max: 0, mean: 0 }, blue: { min: 0, max: 0, mean: 0 }
                    } } },
                    { image: { ...densityReference[2]!.image, compose: "Over" } },
                    { image: { compose: "Screen" } },
                    { image: { compose: "Over" } }
                ]);
            }
            expect(retained ? await readFuseFile(fs, "/in.ppm") : files.get("/in.ppm")).toEqual(new Uint8Array(input));
        }
    });
}
