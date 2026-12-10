import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";

import { runCompareCli, runCompareCliSync, runMagickCli } from "./index.js";

// ImageMagick compares alpha only when both inputs have the channel.
for (const [metric, expected] of [
    ["RMSE", "18918.3 (0.288675)"],
    ["MAE", "10922.5 (0.166667)"],
    ["AE", "0.166667 (0.166667)"],
    ["MSE", "5461.25 (0.0833333)"],
    ["PSNR", "10.7918 (0.0899318)"],
    ["PAE", "32767.5 (0.5)"]
] as const) {
    for (const reverse of [false, true]) {
        it(`${metric} excludes unshared alpha while weighting color (reverse=${reverse})`, async () => {
            const inputs = ["xc:red", "xc:rgba(255,0,0,0.5)"];
            if (reverse) inputs.reverse();
            const args = ["-metric", metric, ...inputs, "null:"];
            const files = new Map<string, Uint8Array>();
            const result = { exitCode: 1, stdout: "", stderr: expected };
            expect(runCompareCliSync(args, files)).toEqual(result);
            expect(await runCompareCli(args, files)).toEqual(result);
            const fixtureFs1 = createMemoryFuseFileSystem();
            onTestFinished(() => fixtureFs1.destroy());
            expect(await runCompareCli(args, { filesystem: (fixtureFs1), cwd: "/" })).toEqual(result);
            expect(await runMagickCli(["compare", ...args], files)).toEqual(result);
        });
    }
}

for (const metric of ["RMSE", "MAE", "AE", "MSE", "PSNR", "PAE"]) {
    it(`${metric} ignores an unshared alpha channel for black pixels and alpha-only selection`, async () => {
        for (const inputs of [
            ["xc:black", "xc:rgba(0,0,0,0.5)"],
            ["xc:rgba(0,0,0,0.5)", "xc:black"],
            ["-channel", "A", "xc:red", "xc:rgba(255,0,0,0.5)"]
        ]) {
            const args = ["-metric", metric, ...inputs, "null:"];
            const expected = { exitCode: metric === "PSNR" ? 1 : 0, stdout: "", stderr: metric === "PSNR" ? "120 (1)" : "0 (0)" };
            expect(runCompareCliSync(args, new Map())).toEqual(expected);
            const fixtureFs2 = createMemoryFuseFileSystem();
            onTestFinished(() => fixtureFs2.destroy());
            expect(await runCompareCli(args, { filesystem: (fixtureFs2), cwd: "/" })).toEqual(expected);
        }
    });
}

it.each([
    ["xc:red", "xc:red", "0 (0)"],
    ["xc:rgba(255,0,0,0.5)", "xc:rgba(255,0,0,0.5)", "0 (0)"],
    ["xc:rgba(255,0,0,1)", "xc:rgba(255,0,0,0.5)", "23170.1 (0.353553)"]
])("preserves RMSE for matching channel layouts: %s / %s", async (first, second, stderr) => {
    const args = ["-metric", "RMSE", first, second, "null:"];
    const expected = { exitCode: stderr === "0 (0)" ? 0 : 1, stdout: "", stderr };
    expect(runCompareCliSync(args, new Map())).toEqual(expected);
    const fixtureFs3 = createMemoryFuseFileSystem();
    onTestFinished(() => fixtureFs3.destroy());
    expect(await runCompareCli(args, { filesystem: (fixtureFs3), cwd: "/" })).toEqual(expected);
});

// ImageMagick 7.1.2 Q16-HDRI: associate colors with alpha, but measure only shared channels.
for (const mode of ["sync", "buffered", "retained"] as const)
for (const reverse of [false, true])
for (const [metric, expected] of Object.entries({
    RMSE: "10879.3 (0.166008)", MAE: "9594.67 (0.146405)",
    AE: "0.146405 (0.146405)", MSE: "1806.05 (0.0275586)",
    PSNR: "15.5974 (0.129979)", PAE: "16448 (0.25098)"
})) {
    it(`${mode}: ${metric} excludes unshared alpha error (reverse=${reverse})`, async () => {
        const images = ["xc:#804020", "xc:rgba(128,64,32,0.5)"];
        if (reverse) images.reverse();
        const args = ["-metric", metric, ...images, "null:"];
        const fixtureFs4 = createMemoryFuseFileSystem();
        onTestFinished(() => fixtureFs4.destroy());
        const result = mode === "sync" ? runCompareCliSync(args, new Map())
            : await runCompareCli(args, mode === "buffered" ? new Map()
                : { filesystem: (fixtureFs4), cwd: "/" });
        expect(result).toEqual({ exitCode: 1, stdout: "", stderr: expected });
    });
}
