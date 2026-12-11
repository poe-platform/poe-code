import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import sharp from "@poe-code/image-ast";

import { runCompareCli, runCompareCliSync } from "./index.js";

const thresholds = ["0", "-1", "1e2", "0.9", "1", "100%", "65535", "100000"];
const metrics = ["AE", "MAE", "RMSE", "NCC", "SSIM"];

for (const metric of metrics) {
    it(`does not suppress ordinary ${metric} differences with a subimage threshold`, async () => {
        const images = await Promise.all(["red", "blue"].map(background =>
            sharp({ create: { width: 3, height: 2, channels: 3, background } }).png().toBuffer()));
        const files = new Map([["a.png", images[0]!], ["b.png", images[1]!]]);
        const filesystem = createMemoryFuseFileSystem();
        onTestFinished(() => filesystem.destroy());
        for (const [name, bytes] of files)
            await writeFuseFile(filesystem, `/${name}`, bytes);
        for (const input of [files, { filesystem:filesystem, cwd: "/" }]) {
            const baseline = await runCompareCli(["-metric", metric, "a.png", "b.png", "null:"], input);
            expect(baseline.exitCode).toBe(1);
            for (const threshold of thresholds) {
                const result = await runCompareCli(["-metric", metric, "-dissimilarity-threshold", threshold, "a.png", "b.png", "null:"], input);
                expect(result).toEqual(baseline);
            }
            if (metric === "AE") {
                expect(baseline.stderr).toBe("4 (0.666667)");
                const identical = await runCompareCli(["-metric", metric, "-dissimilarity-threshold", "1", "a.png", "a.png", "null:"], input);
                expect(identical).toMatchObject({ exitCode: 0, stderr: "0 (0)" });
            }
        }
    });
}

const invalidThresholds = ["bogus", "NaN", "Infinity", "12bogus", "", " ", "bogus%"];

it("rejects invalid dissimilarity thresholds across compare entry points", async () => {
    const images = await Promise.all(["red", "blue"].map(background =>
        sharp({ create: { width: 1, height: 1, channels: 3, background } }).png().toBuffer()));
    const files = new Map([["a.png", images[0]!], ["b.png", images[1]!]]);
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    for (const [name, bytes] of files)
        await writeFuseFile(filesystem, `/${name}`, bytes);
    for (const threshold of invalidThresholds) {
        const args = ["-metric", "AE", "-dissimilarity-threshold", threshold, "a.png", "b.png", "null:"];
        const expected = { exitCode: 2, stdout: "", stderr: `compare: invalid argument for option '-dissimilarity-threshold': ${threshold}\n` };
        expect(runCompareCliSync(args, files)).toEqual(expected);
        expect(await runCompareCli(args, files)).toEqual(expected);
        expect(await runCompareCli(args, { filesystem:filesystem, cwd: "/" })).toEqual(expected);
    }
    expect(await runCompareCli(["a.png", "b.png", "null:", "-dissimilarity-threshold"], files))
        .toMatchObject({ exitCode: 2, stdout: "", stderr: "compare: invalid argument for option '-dissimilarity-threshold': \n" });
});
