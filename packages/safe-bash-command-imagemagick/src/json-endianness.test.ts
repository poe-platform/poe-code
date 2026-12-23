import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";
import { parseAllDocuments } from "yaml";

import { runMagickCli, runMagickCliSync } from "./index.js";
import cases from "./fixtures/json-endianness.json" with { type: "json" };

// Recorded with ImageMagick 7.1.2-35 Q16-HDRI on little-endian x86-64.
const ppm = Uint8Array.from(Buffer.from("50360a3320320a3235350a000a141e28323c46505a646e78828c96a0aa", "hex"));

for (const retained of [false, true]) for (const format of ["json", "yaml"]) {
    it.each(["-", "/report.meta"])(`describes frame endianness (${format}, retained=${retained}, %s)`, async destination => {
        const files = new Map([["/in.ppm", ppm.slice()]]);
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        await writeFuseFile(fs, "/in.ppm", ppm);
        let live = 0, peak = 0;
        const memoryBudget = { reserve(bytes: number) {
            live += bytes;
            peak = Math.max(peak, live);
            return () => { live -= bytes; };
        } };
        for (const fixture of cases) for (let repeat = 0; repeat < 2; repeat++) {
            const args = [...fixture.args, `${format}:${destination}`];
            const result = retained ? await runMagickCli(args, { filesystem: fs, cwd: "/", memoryBudget }) : runMagickCliSync(args, files);
            expect(result.exitCode, result.stderr).toBe(0);
            expect(result.stderr).toBe("");
            if (destination !== "-") expect(result.stdout).toBe("");
            const text = destination === "-" ? result.stdout : new TextDecoder().decode(retained ? await readFuseFile(fs, destination) : files.get(destination));
            const frames = format === "json" ? JSON.parse(text) : parseAllDocuments(text).map(document => document.toJSON());
            expect(frames.map(({ image }: { image: Record<string, unknown> }) => ({
                endianness: image.endianness, geometry: image.geometry, channelStatistics: image.channelStatistics
            }))).toEqual(fixture.images);
            expect(retained ? await readFuseFile(fs, "/in.ppm") : files.get("/in.ppm")).toEqual(ppm);
            expect(live).toBe(0);
        }
        if (retained) expect(peak).toBeGreaterThan(0);
    });
}

it.each(["json", "yaml"])("keeps endianness in frame order (%s)", format => {
    const result = runMagickCliSync(["xc:red", "/in.ppm", "xc:blue", `${format}:-`], new Map([["/in.ppm", ppm]]));
    expect(result.exitCode, result.stderr).toBe(0);
    const frames = format === "json" ? JSON.parse(result.stdout) : parseAllDocuments(result.stdout).map(document => document.toJSON());
    expect(frames.map(({ image }: { image: { endianness: string } }) => image.endianness)).toEqual(["LSB", "Undefined", "LSB"]);
});
