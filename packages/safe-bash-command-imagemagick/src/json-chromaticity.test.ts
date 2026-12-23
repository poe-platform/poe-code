import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";
import { parseAllDocuments } from "yaml";

import { runMagickCli, runMagickCliSync } from "./index.js";
import reference from "./fixtures/json-chromaticity.json" with { type: "json" };

// PPM reference: ImageMagick 7.1.2-35 Q16-HDRI; setting/reset controls: 7.1.2-36.
const input = Buffer.from("50360a3320320a3235350a000a141e28323c46505a646e78828c96a0aa", "hex");

for (const retained of [false, true]) for (const format of ["json", "yaml"]) {
    it(`reports chromaticity and intent from each frame (${format}, retained=${retained})`, async () => {
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        const files = new Map([["/in.ppm", new Uint8Array(input)]]);
        await writeFuseFile(fs, "/in.ppm", input);
        let reserved = 0, peak = 0;
        const access = { filesystem: fs, cwd: "/", memoryBudget: {
            reserve(bytes: number) {
                reserved += bytes;
                peak = Math.max(peak, reserved);
                return () => { reserved -= bytes; };
            }
        } };
        for (let repeat = 0; repeat < 2; repeat++) {
            const args = ["(", "/in.ppm", ")", ...reference.args, "-write", `${format}:/report`, `${format}:-`];
            const result = retained ? await runMagickCli(args, access) : runMagickCliSync(args, files);
            expect(result.exitCode, result.stderr).toBe(0);
            expect(result.stderr).toBe("");
            expect(reserved).toBe(0);
            const report = retained ? await readFuseFile(fs, "/report") : files.get("/report");
            for (const text of [result.stdout, new TextDecoder().decode(report)]) {
                const frames = format === "json" ? JSON.parse(text) : parseAllDocuments(text).map(document => document.toJSON());
                expect(frames).toHaveLength(4);
                expect(frames).toMatchObject([reference.default, ...reference.frames].map(image => ({ image })));
                expect(frames[3].image).not.toHaveProperty("chromaticity");
            }
            expect(retained ? await readFuseFile(fs, "/in.ppm") : files.get("/in.ppm")).toEqual(new Uint8Array(input));
        }
        if (retained) expect(peak).toBeGreaterThan(0);
    });
}

it.each(["Gray", "RGB"])("omits unset %s chromaticity and retains an explicit primary", colorspace => {
    // ImageMagick 7.1.2-36 Q16-HDRI clears all four primaries for these colorspaces.
    const files = new Map<string, Uint8Array>();
    for (const options of [[], ["-red-primary", "0.4,0.2"]]) {
        const result = runMagickCliSync(["xc:red", "-colorspace", colorspace, ...options, "json:-"], files);
        expect(result.exitCode, result.stderr).toBe(0);
        const image = JSON.parse(result.stdout)[0].image;
        if (options.length) expect(image.chromaticity).toEqual({
            redPrimary: { x: 0.4, y: 0.2 }, greenPrimary: { x: 0, y: 0 },
            bluePrimary: { x: 0, y: 0 }, whitePrimary: { x: 0, y: 0 }
        });
        else expect(image).not.toHaveProperty("chromaticity");
    }
});
