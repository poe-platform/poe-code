import { expect, it } from "vitest";

import { runCompareCliSync, runConvertCliSync } from "./index.js";
import fixtures from "./compare-tiff-cmyk-fixtures.json" with { type: "json" };

// Independently generated with native ImageMagick from literal CMYK colors.

    it.each([
        { args: ["compare", "-metric", "RMSE", "swatch.tif", "xc:cmyk(20%,40%,60%,80%)", "null:"], stdout: "", stderr: "0 (0)" },
        { args: ["swatch.tif", "-format", "%[colorspace] %[pixel:p{0,0}]", "info:"], stdout: "CMYK cmyk(51,102,153,204)", stderr: "" },
        { args: ["compare", "-metric", "RMSE", "-subimage-search", "-channel", "K", "ink.tif", "swatch.tif", "null:"], stdout: "", stderr: "0 (0) @ 1,0 [0]" },
        { args: ["compare", "-metric", "RMSE", "-subimage-search", "ink.tif", "swatch.tif", "null:"], stdout: "", stderr: "0 (0) @ 1,0 [0]" },
        { args: ["compare", "-metric", "RMSE", "swatch.miff", "xc:cmyk(20%,40%,60%,80%)", "null:"], stdout: "", stderr: "0 (0)" }
    ])(`sync: preserves TIFF inks for $args`, async ({ args, stdout: expectedOut, stderr: expectedErr }) => {
        const files = new Map(Object.entries(fixtures).map(([name, base64]) => [name, Buffer.from(base64, "base64")]));

        const result = args[0] === "compare" ? runCompareCliSync(args.slice(1), files) : runConvertCliSync(args, files);
        expect({ ...result, stdout: result.stdout.trim(), stderr: result.stderr.trim() }).toEqual({ exitCode: 0, stdout: expectedOut, stderr: expectedErr });
    });
