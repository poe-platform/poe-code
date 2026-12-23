import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";
import { parseAllDocuments } from "yaml";

import { runMagickCli, runMagickCliSync } from "./index.js";

// Recorded with ImageMagick 7.1.2-35 Q16-HDRI.
const ppm = Uint8Array.from(Buffer.from("50360a3320320a3235350a000a141e28323c46505a646e78828c96a0aa", "hex"));
const expected = {
    format: "PPM",
    formatDescription: "Portable pixmap format (color)",
    mimeType: "image/x-portable-pixmap",
    geometry: { width: 3, height: 2, x: 0, y: 0 },
    channelStatistics: {
        red: { min: 0, max: 150, mean: 75 },
        green: { min: 10, max: 160, mean: 85 },
        blue: { min: 20, max: 170, mean: 95 }
    }
};

for (const retained of [false, true]) {
    for (const format of ["json", "yaml"]) {
        it.each(["-", "/report.meta"])(`reports PPM format metadata (${format}, retained=${retained}, %s)`, async destination => {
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
            for (let repeat = 0; repeat < 2; repeat++) {
                const args = ["/in.ppm", `${format}:${destination}`];
                const result = retained
                    ? await runMagickCli(args, { filesystem: fs, cwd: "/", memoryBudget })
                    : runMagickCliSync(args, files);
                expect(result.exitCode, result.stderr).toBe(0);
                expect(result.stderr).toBe("");
                const text = destination === "-" ? result.stdout : new TextDecoder().decode(retained
                    ? await readFuseFile(fs, destination) : files.get(destination));
                const frames = format === "json" ? JSON.parse(text) : parseAllDocuments(text).map(document => document.toJSON());
                expect(frames).toMatchObject([{ image: expected }]);
                expect(retained ? await readFuseFile(fs, "/in.ppm") : files.get("/in.ppm")).toEqual(ppm);
                expect(live).toBe(0);
            }
            if (retained) expect(peak).toBeGreaterThan(0);
        });
    }
}

it.each(["json", "yaml"])("keeps source format metadata in frame order (%s)", format => {
    const files = new Map([
        ["/color.data", ppm],
        ["/gray.data", Uint8Array.from([...new TextEncoder().encode("P5\n1 1\n255\n"), 80])]
    ]);
    const result = runMagickCliSync(["/color.data", "/gray.data", `${format}:-`], files);
    expect(result.exitCode, result.stderr).toBe(0);
    const frames = format === "json" ? JSON.parse(result.stdout) : parseAllDocuments(result.stdout).map(document => document.toJSON());
    expect(frames).toMatchObject([
        { image: expected },
        { image: { format: "PGM", formatDescription: "Portable graymap format (gray scale)", mimeType: "image/x-portable-graymap" } }
    ]);
});
