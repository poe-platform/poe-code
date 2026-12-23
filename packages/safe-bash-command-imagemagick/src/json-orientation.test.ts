import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";
import { parseAllDocuments } from "yaml";

import { runConvertCli, runMagickCliSync } from "./index.js";
import reference from "./fixtures/json-orientation.json" with { type: "json" };

// Recorded ImageMagick 7.1.2-35 Q16-HDRI descriptions.
const input = Buffer.from("50360a3320320a3235350a000a141e28323c46505a646e78828c96a0aa", "hex");

for (const retained of [false, true]) for (const format of ["json", "yaml"]) {
    it(`reports each frame's orientation without changing pixels or statistics (${format}, retained=${retained})`, async () => {
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        const files = new Map([["/in.ppm", new Uint8Array(input)]]);
        await writeFuseFile(fs, "/in.ppm", input);
        let reserved = 0;
        const access = retained ? { filesystem: fs, cwd: "/", memoryBudget: {
            reserve(bytes: number) { reserved += bytes; return () => { reserved -= bytes; }; }
        } } : files;
        const args = reference.flatMap(frame => ["(", ...frame.args, ")"]);
        for (let repeat = 0; repeat < 2; repeat++) {
            const result = await runConvertCli(["-respect-parentheses", ...args, "-write", `${format}:/report`, `${format}:-`], access);
            expect(result.exitCode, result.stderr).toBe(0);
            expect(result.stderr).toBe("");
            expect(reserved).toBe(0);
            const report = retained ? await readFuseFile(fs, "/report") : files.get("/report");
            for (const text of [result.stdout, new TextDecoder().decode(report)]) {
                const descriptions = format === "json" ? JSON.parse(text) : parseAllDocuments(text).map(document => document.toJSON());
                expect(descriptions).toHaveLength(reference.length);
                expect(descriptions).toMatchObject(reference.map(({ image }) => ({ image })));
            }
            expect(retained ? await readFuseFile(fs, "/in.ppm") : files.get("/in.ppm")).toEqual(new Uint8Array(input));
        }
    });
}

it("uses the active output orientation for every frame (sync)", () => {
    const result = runMagickCliSync(["xc:blue", "-orient", "RightTop", "xc:red", "-orient", "LeftBottom", "json:-"], new Map());
    expect(result.exitCode, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject([
        { image: { orientation: "LeftBottom" } },
        { image: { orientation: "LeftBottom" } }
    ]);
});
