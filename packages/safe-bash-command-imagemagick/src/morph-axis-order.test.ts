import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { describe, expect, it, onTestFinished } from "vitest";
import { runConvertCli, runMagickCli } from "./index.js";
import fixture from "./morph-axis-order-fixture.json" with { type: "json" };

// Recorded ImageMagick 7.1.2-37 Q16-HDRI output: the 12x12 input grows to
// 16x14, whose scale ratio lies between 1 and the horizontal-first cutoff 1.15.
// The horizontal-first control reinterprets the first input as 36x12, making
// the second input grow to 20x12 (ratio 5/3). Recorded with 7.1.2-32 Q16-HDRI.
describe.each(["map", "retained"])("RGBA morph axis order (%s)", mode => {
    it.each([false, true])("matches recorded samples, horizontalFirst=%s", async horizontalFirst => {
        const files = new Map(Object.entries(fixture.files).map(([path, hex]) => [path, Buffer.from(hex, "hex")]));
        if (horizontalFirst) Buffer.from(fixture.horizontalFirst.header).copy(files.get("/f0.pam")!);
        const fs = createMemoryFuseFileSystem();
        onTestFinished(() => fs.destroy());
        for (const [path, bytes] of files) await writeFuseFile(fs, path, bytes);
        const result = mode === "map" ? await runConvertCli(fixture.args, files)
            : await runMagickCli(fixture.args, { filesystem: fs, cwd: "/" });
        expect(result.exitCode, result.stderr).toBe(0);
        for (const [path, hex] of Object.entries(horizontalFirst ? fixture.horizontalFirst.expected : fixture.expected)) {
            const output = mode === "map" ? files.get(path)! : await readFuseFile(fs, path);
            expect(Buffer.from(output).toString("hex")).toBe(hex);
        }
    });
});
