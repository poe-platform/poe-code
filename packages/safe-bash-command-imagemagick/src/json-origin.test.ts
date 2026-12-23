import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";
import { parseAllDocuments } from "yaml";

import { runMagickCli, runMagickCliSync } from "./index.js";
import { imageDescription } from "./json-output.js";

const input = Buffer.from("50360a3320320a3235350a000a141e28323c46505a646e78828c96a0aa", "hex");

for (const retained of [false, true]) for (const format of ["json", "yaml"]) {
    it(`reports crop origins in frame order (${format}, retained=${retained})`, async () => {
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        const files = new Map([["/in.ppm", new Uint8Array(input)]]);
        await writeFuseFile(fs, "/in.ppm", input);
        let reserved = 0;
        const access = { filesystem: fs, cwd: "/", memoryBudget: {
            reserve(bytes: number) { reserved += bytes; return () => { reserved -= bytes; }; }
        } };
        for (let repeat = 0; repeat < 2; repeat++) {
            const args = ["(", "/in.ppm", ")", "(", "/in.ppm", "-crop", "2x1+1+1", ")", "(", "/in.ppm", "-crop", "2x1+1+1", "+repage", ")", "-write", `${format}:/report`, `${format}:-`];
            const result = retained ? await runMagickCli(args, access) : runMagickCliSync(args, files);
            expect(result.exitCode, result.stderr).toBe(0);
            expect(result.stderr).toBe("");
            expect(reserved).toBe(0);
            const report = retained ? await readFuseFile(fs, "/report") : files.get("/report");
            for (const text of [result.stdout, new TextDecoder().decode(report)]) {
                const descriptions = format === "json" ? JSON.parse(text) : parseAllDocuments(text).map(document => document.toJSON());
                expect(descriptions).toHaveLength(3);
                expect(descriptions[0].image).not.toHaveProperty("originGeometry");
                // Recorded ImageMagick 7.1.2-35 Q16-HDRI crop output.
                expect(descriptions[1].image).toMatchObject({
                    originGeometry: "+1+1",
                    geometry: { width: 2, height: 1, x: 0, y: 0 },
                    pageGeometry: { width: 3, height: 2, x: 1, y: 1 },
                    channelStatistics: {
                        red: { min: 120, max: 150, mean: 135, median: 120, standardDeviation: 21.2132, kurtosis: -2.75, skewness: 0, entropy: 1 },
                        green: { min: 130, max: 160, mean: 145, median: 130, standardDeviation: 21.2132, kurtosis: -2.75, skewness: 0, entropy: 1 },
                        blue: { min: 140, max: 170, mean: 155, median: 140, standardDeviation: 21.2132, kurtosis: -2.75, skewness: 0, entropy: 1 }
                    }
                });
                expect(descriptions[2].image).not.toHaveProperty("originGeometry");
                expect(descriptions[2].image.geometry).toEqual(descriptions[1].image.geometry);
                expect(descriptions[2].image.channelStatistics).toEqual(descriptions[1].image.channelStatistics);
            }
            expect(retained ? await readFuseFile(fs, "/in.ppm") : files.get("/in.ppm")).toEqual(new Uint8Array(input));
        }
    });
}

it.each([
    { x: -2, y: 3, origin: "-2+3" },
    { x: 0, y: -3, origin: "+0-3" },
    { x: 2, y: 0, origin: "+2+0" }
])("formats signed origins from metadata alone ($origin)", ({ x, y, origin }) => {
    const description = imageDescription({ width: 2, height: 1, format: "ppm", space: "srgb", depth: "uchar", virtualCanvas: { width: 3, height: 2, x, y } }, {}, {}, { scene: 0, scenes: 1, delay: 0, iterations: 0 });
    expect(JSON.parse(description).image.originGeometry).toBe(origin);
});
