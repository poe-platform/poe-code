import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";
import { parseAllDocuments } from "yaml";

import { runMagickCli, runMagickCliSync } from "./index.js";
import reference from "./fixtures/json-image-statistics.json" with { type: "json" };

// Recorded ImageMagick 7.1.2-35 Q16-HDRI output; CMYK and precision use 7.1.2-36.
const input = Buffer.from("50360a3320320a3235350a000a141e28323c46505a646e78828c96a0aa", "hex");

for (const retained of [false, true]) for (const format of ["json", "yaml"]) {
    it(`reports aggregate statistics in frame order (${format}, retained=${retained})`, async () => {
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        const files = new Map([["/in.ppm", new Uint8Array(input)]]);
        await writeFuseFile(fs, "/in.ppm", input);
        const args = reference.flatMap(frame => ["(", ...frame.args, ")"]);
        const expected = reference.flatMap(frame => frame.images.map(image => ({ image })));
        for (let repeat = 0; repeat < 2; repeat++) {
            const argv = ["-respect-parentheses", ...args, "-write", `${format}:/report`, `${format}:-`];
            const result = retained ? await runMagickCli(argv, { filesystem: fs, cwd: "/" }) : runMagickCliSync(argv, files);
            expect(result.exitCode, result.stderr).toBe(0);
            expect(result.stderr).toBe("");
            const report = retained ? await readFuseFile(fs, "/report") : files.get("/report");
            for (const text of [result.stdout, new TextDecoder().decode(report)]) {
                const descriptions = format === "json" ? JSON.parse(text) : parseAllDocuments(text).map(document => document.toJSON());
                expect(descriptions).toHaveLength(expected.length);
                expect(descriptions).toMatchObject(expected);
                expect(descriptions[1].image).not.toHaveProperty("imageStatistics");
            }
            expect(retained ? await readFuseFile(fs, "/in.ppm") : files.get("/in.ppm")).toEqual(new Uint8Array(input));
        }
    });
}

it("honors output depth and precision without mutating pixels", () => {
    const files = new Map([["/in.ppm", new Uint8Array(input)]]);
    const result = runMagickCliSync(["/in.ppm", "-depth", "16", "-precision", "3", "-write", "json:/report", "-depth", "8", "rgb:-"], files);
    expect(result.exitCode, result.stderr).toBe(0);
    expect(result.stdoutBytes).toEqual(new Uint8Array(input.subarray(input.length - 18)));
    expect(JSON.parse(new TextDecoder().decode(files.get("/report")))[0].image.imageStatistics).toEqual({ Overall: {
        min: 0, max: 43700, mean: 21800, median: 18000, standardDeviation: 14400, kurtosis: -1.8, skewness: 0, entropy: 1
    } });
});

it("keeps retained cache fallback and output resource failures intact", async () => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/in.ppm", input);
    const access = { filesystem: fs, cwd: "/" };
    const result = await runMagickCli(["-limit", "memory", "0", "/in.ppm", "json:/report"], access);
    expect(result).toEqual({ exitCode: 0, stdout: "", stderr: "" });
    const report = await readFuseFile(fs, "/report");
    expect(JSON.parse(new TextDecoder().decode(report))).toMatchObject(reference[0]!.images.map(image => ({ image })));
    const failure = await runMagickCli(["-limit", "memory", "0", "-limit", "map", "0", "-limit", "disk", "0", "/in.ppm", "json:/report"], access);
    expect(failure.exitCode).toBe(1);
    expect(failure.stderr).toContain("resource limit");
    expect(await readFuseFile(fs, "/report")).toEqual(report);
    expect(await readFuseFile(fs, "/in.ppm")).toEqual(new Uint8Array(input));
});

it("averages channel metrics before rounding to the requested precision", () => {
    const ppm = new Uint8Array([...new TextEncoder().encode("P6\n2 1\n255\n"), 0, 0, 0, 255, 250, 247]);
    const result = runMagickCliSync(["/in.ppm", "-precision", "3", "json:-"], new Map([["/in.ppm", ppm]]));
    expect(result.exitCode, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)[0].image).toMatchObject({
        imageStatistics: { Overall: { mean: 125 } },
        channelStatistics: { red: { mean: 128 }, green: { mean: 125 }, blue: { mean: 124 } }
    });
});
