import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";
import { parseAllDocuments } from "yaml";

import { runMagickCli, runMagickCliSync } from "./index.js";
import cases from "./fixtures/json-animation.json" with { type: "json" };

// Recorded with ImageMagick 7.1.2-35 Q16-HDRI.
for (const retained of [false, true]) for (const format of ["json", "yaml"]) {
    it.each(["-", "/report.meta"])(`reports animation metadata (${format}, retained=${retained}, %s)`, async destination => {
        const files = new Map<string, Uint8Array>();
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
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
            const text = destination === "-" ? result.stdout : new TextDecoder().decode(retained ? await readFuseFile(fs, destination) : files.get(destination));
            const frames = format === "json" ? JSON.parse(text) : parseAllDocuments(text).map(document => document.toJSON());
            expect(frames.map(({ image }: { image: Record<string, unknown> }) => Object.fromEntries(
                ["scene", "scenes", "dispose", "delay", "iterations", "geometry", "channelStatistics"].filter(key => key in image).map(key => [key, image[key]])
            ))).toEqual(fixture.images);
            expect(live).toBe(0);
        }
        if (retained) expect(peak).toBeGreaterThan(0);
    });
}

// Two lossless WebP frames: red at 70 ms, blue at 130 ms.
const webp = Uint8Array.from(Buffer.from("UklGRoQAAABXRUJQVlA4WAoAAAACAAAAAQAAAAAAQU5JTQYAAAD/////AABBTk1GKAAAAAAAAAAAAAEAAAAAAEYAAAJWUDhMDwAAAC8BAAAABxD9j/4HIqL/AQBBTk1GKAAAAAAAAAAAAAEAAAAAAIIAAAJWUDhMDwAAAC8BAAAABxDR//4HIqL/AQA=", "base64"));

for (const retained of [false, true]) it(`preserves decoded timing, exact ticks, settings and pixels (retained=${retained})`, async () => {
    const files = new Map([["/in.webp", webp.slice()]]);
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/in.webp", webp);
    const args = ["/in.webp", "-write", "json:/decoded.json", "-set", "delay", "1001x30000", "-loop", "4", "-scene", "7",
        "-write", "json:/exact.json", "-depth", "8", "-write", "rgb:/pixels.raw", "+loop", "json:-"];
    const result = retained ? await runMagickCli(args, { filesystem: fs, cwd: "/" }) : await runMagickCli(args, files);
    expect(result.exitCode, result.stderr).toBe(0);
    expect(result.stderr).toBe("");
    const decoded = JSON.parse(new TextDecoder().decode(retained ? await readFuseFile(fs, "/decoded.json") : files.get("/decoded.json")));
    expect(decoded).toMatchObject([{ image: { delay: "70x1000" } }, { image: { delay: "130x1000" } }]);
    const exact = JSON.parse(new TextDecoder().decode(retained ? await readFuseFile(fs, "/exact.json") : files.get("/exact.json")));
    expect(exact).toMatchObject([7, 8].map(scene => ({ image: { scene, scenes: 2, delay: "1001x30000", iterations: 4 } })));
    expect(JSON.parse(result.stdout)).toMatchObject([7, 8].map(scene => ({ image: { scene, scenes: 2, delay: "1001x30000", iterations: 0 } })));
    expect(retained ? await readFuseFile(fs, "/pixels.raw") : files.get("/pixels.raw")).toEqual(Uint8Array.of(255, 0, 0, 255, 0, 0, 0, 0, 255, 0, 0, 255));
    expect(retained ? await readFuseFile(fs, "/in.webp") : files.get("/in.webp")).toEqual(webp);
});
