import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";
import { parseAllDocuments } from "yaml";
import { runMagickCli, runMagickCliSync } from "./index.js";

// Recorded with ImageMagick 7.1.2-35 Q16-HDRI (x86-64 little-endian).
const ppm = Uint8Array.from(Buffer.from("50360a3320320a3235350a000a141e28323c46505a646e78828c96a0aa", "hex"));
const cases = [
    { args: [], tainted: false, width: 3, height: 2 },
    { args: ["-rotate", "90"], tainted: true, width: 2, height: 3 },
    { args: ["-colorspace", "Gray"], tainted: true, width: 3, height: 2 }
];

for (const retained of [false, true]) for (const format of ["json", "yaml"]) {
    it.each(["-", "/report.meta"])(`reports pixel changes (${format}, retained=${retained}, %s)`, async destination => {
        const files = new Map([["/in.ppm", ppm.slice()]]), fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        await writeFuseFile(fs, "/in.ppm", ppm);
        let live = 0, peak = 0;
        const memoryBudget = { reserve(bytes: number) {
            live += bytes; peak = Math.max(peak, live);
            return () => { live -= bytes; };
        } };
        for (const sample of cases) for (let repeat = 0; repeat < 2; repeat++) {
            const args = ["/in.ppm", ...sample.args, `${format}:${destination}`];
            const result = retained ? await runMagickCli(args, { filesystem: fs, cwd: "/", memoryBudget }) : runMagickCliSync(args, files);
            expect(result.exitCode, result.stderr).toBe(0);
            expect(result.stderr).toBe("");
            if (destination !== "-") expect(result.stdout).toBe("");
            const text = destination === "-" ? result.stdout : new TextDecoder().decode(retained ? await readFuseFile(fs, destination) : files.get(destination));
            const frames = format === "json" ? JSON.parse(text) : parseAllDocuments(text).map(document => document.toJSON());
            expect(frames).toMatchObject([{ image: { tainted: sample.tainted, geometry: { width: sample.width, height: sample.height, x: 0, y: 0 } } }]);
            expect(frames[0].image.channelStatistics).toMatchObject(sample.args.includes("Gray")
                ? { gray: { min: 8.5953, max: 158.595, mean: 83.5953 } }
                : { red: { min: 0, max: 150, mean: 75 }, green: { min: 10, max: 160, mean: 85 }, blue: { min: 20, max: 170, mean: 95 } });
            expect(retained ? await readFuseFile(fs, "/in.ppm") : files.get("/in.ppm")).toEqual(ppm);
            expect(live).toBe(0);
        }
        if (retained) expect(peak).toBeGreaterThan(0);
    });
}

it.each([false, true])("keeps taint per frame across cloning and metadata changes (retained=%s)", async retained => {
    const files = new Map([["/in.ppm", ppm.slice()]]), fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/in.ppm", ppm);
    const args = ["/in.ppm", "(", "+clone", "-rotate", "90", "-rotate", "270", ")", "-set", "comment", "metadata only", "-write", "json:/first.json", "json:-"];
    const result = retained ? await runMagickCli(args, { filesystem: fs, cwd: "/" }) : runMagickCliSync(args, files);
    expect(result.exitCode, result.stderr).toBe(0);
    const expected = [false, true].map(tainted => ({ image: { tainted, geometry: { width: 3, height: 2 }, properties: { comment: "metadata only" } } }));
    expect(JSON.parse(result.stdout)).toMatchObject(expected);
    expect(JSON.parse(new TextDecoder().decode(retained ? await readFuseFile(fs, "/first.json") : files.get("/first.json")))).toMatchObject(expected);
});
