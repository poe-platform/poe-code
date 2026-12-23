import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";
import { parseAllDocuments } from "yaml";

import { runMagickCli, runMagickCliSync } from "./index.js";

// Recorded with ImageMagick 7.1.2-35 Q16-HDRI.
const ppm = Uint8Array.from(Buffer.from("50360a3320320a3235350a000a141e28323c46505a646e78828c96a0aa", "hex"));
const cases = [
    {
        args: ["xc:red", "-compress", "Zip", "-interlace", "Plane"],
        image: {
            compression: "Zip", interlace: "Plane",
            geometry: { width: 1, height: 1, x: 0, y: 0 },
            channelStatistics: {
                red: { min: 65535, max: 65535, mean: 65535 },
                green: { min: 0, max: 0, mean: 0 },
                blue: { min: 0, max: 0, mean: 0 }
            }
        }
    },
    {
        args: ["/in.ppm"],
        image: {
            compression: "Undefined", interlace: "None",
            geometry: { width: 3, height: 2, x: 0, y: 0 },
            channelStatistics: {
                red: { min: 0, max: 150, mean: 75 },
                green: { min: 10, max: 160, mean: 85 },
                blue: { min: 20, max: 170, mean: 95 }
            }
        }
    }
];

for (const retained of [false, true]) {
    for (const format of ["json", "yaml"]) {
        it.each(["-", "/report.meta"])(`reports compression and interlace (${format}, retained=${retained}, %s)`, async destination => {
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
            for (const sample of cases) {
                for (let repeat = 0; repeat < 2; repeat++) {
                    const args = [...sample.args, `${format}:${destination}`];
                    const result = retained
                        ? await runMagickCli(args, { filesystem: fs, cwd: "/", memoryBudget })
                        : runMagickCliSync(args, files);
                    expect(result.exitCode, result.stderr).toBe(0);
                    expect(result.stderr).toBe("");
                    if (destination !== "-") expect(result.stdout).toBe("");
                    const text = destination === "-" ? result.stdout : new TextDecoder().decode(retained
                        ? await readFuseFile(fs, destination) : files.get(destination));
                    const frames = format === "json" ? JSON.parse(text) : parseAllDocuments(text).map(document => document.toJSON());
                    expect(frames).toMatchObject([{ image: sample.image }]);
                    expect(retained ? await readFuseFile(fs, "/in.ppm") : files.get("/in.ppm")).toEqual(ppm);
                    expect(live).toBe(0);
                }
            }
            if (retained) expect(peak).toBeGreaterThan(0);
        });
    }
}

it.each(["json", "yaml"])("keeps compression settings in frame order (%s)", format => {
    const result = runMagickCliSync([
        "-respect-parentheses", "(", "xc:red", "-compress", "Zip", "-interlace", "Plane", ")",
        "(", "xc:blue", "-compress", "RLE", "-interlace", "Line", ")", `${format}:-`
    ], new Map());
    expect(result.exitCode, result.stderr).toBe(0);
    const frames = format === "json" ? JSON.parse(result.stdout) : parseAllDocuments(result.stdout).map(document => document.toJSON());
    expect(frames).toMatchObject([
        { image: { compression: "Zip", interlace: "Plane" } },
        { image: { compression: "RLE", interlace: "Line" } }
    ]);
});
