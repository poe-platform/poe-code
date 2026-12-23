import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";
import { parseAllDocuments } from "yaml";

import { runConvertCli } from "./index.js";
import reference from "./fixtures/json-density.json" with { type: "json" };

// Recorded ImageMagick 7.1.2-35 Q16-HDRI descriptions.
const input = Buffer.from("50360a3320320a3235350a000a141e28323c46505a646e78828c96a0aa", "hex");

for (const retained of [false, true]) for (const format of ["json", "yaml"]) {
    it(`reports frame density and preserves pixels and statistics (${format}, retained=${retained})`, async () => {
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        const files = new Map([["/in.ppm", new Uint8Array(input)]]);
        await writeFuseFile(fs, "/in.ppm", input);
        const access = retained ? { filesystem: fs, cwd: "/" } : files;
        for (const { args, image } of reference) for (let repeat = 0; repeat < 2; repeat++) {
            const result = await runConvertCli([...args, "-write", `${format}:/report`, `${format}:-`], access);
            expect(result.exitCode, result.stderr).toBe(0);
            expect(result.stderr).toBe("");
            const report = retained ? await readFuseFile(fs, "/report") : files.get("/report");
            for (const text of [result.stdout, new TextDecoder().decode(report)]) {
                const descriptions = format === "json" ? JSON.parse(text) : parseAllDocuments(text).map(document => document.toJSON());
                expect(descriptions).toMatchObject([{ image }]);
                if (!("resolution" in image)) {
                    expect(descriptions[0].image).not.toHaveProperty("resolution");
                    expect(descriptions[0].image).not.toHaveProperty("printSize");
                }
            }
            expect(retained ? await readFuseFile(fs, "/in.ppm") : files.get("/in.ppm")).toEqual(new Uint8Array(input));
        }
    });

    it(`uses each frame's density in order (${format}, retained=${retained})`, async () => {
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        const files = new Map([["/in.ppm", new Uint8Array(input)]]);
        await writeFuseFile(fs, "/in.ppm", input);
        const args = reference.flatMap(frame => ["(", ...frame.args, ")"]);
        const result = await runConvertCli(["-respect-parentheses", ...args, `${format}:-`], retained ? { filesystem: fs, cwd: "/" } : files);
        expect(result.exitCode, result.stderr).toBe(0);
        const descriptions = format === "json" ? JSON.parse(result.stdout) : parseAllDocuments(result.stdout).map(document => document.toJSON());
        expect(descriptions).toMatchObject(reference.map(({ image }) => ({ image })));
    });
}
