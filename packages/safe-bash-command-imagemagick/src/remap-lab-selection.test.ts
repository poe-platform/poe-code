import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI selects light gray in Lab, dark gray in sRGB.

    it.each([
        ["Lab", ["xc:#555555", "xc:#999999", "+append"], "999999ff"],
        ["Lab", ["xc:#999999", "xc:#555555", "+append"], "999999ff"],
        ["Lab", ["xc:#555555"], "555555ff"],
        ["Lab", ["xc:#999999"], "999999ff"],
        ["sRGB", ["xc:#555555", "xc:#999999", "+append"], "555555ff"],
    ] as const)(`sync: selects the native palette entry in %s from %j`, async (space, palette, rgba) => {
        for (const dither of [["+dither"], ["-dither", "FloydSteinberg"], ["-dither", "Riemersma"]]) {

            const files = new Map<string, Uint8Array>();
            const argv = ["(", ...palette, "-colorspace", space, "-write", "mpr:p", "+delete", ")",
                "xc:#34a05c", "-colorspace", space, ...dither, "-remap", "mpr:p",
                "-colorspace", "sRGB", "-depth", "8", "rgba:out.raw"];

            const result = runConvertCliSync(argv, files);
            expect(result.exitCode, String(result.stderr)).toBe(0);
            expect(result.stderr).toBe("");
            const output = files.get("out.raw")!;
            expect(Buffer.from(output).toString("hex"), dither.join(" ")).toBe(rgba);
        }
    });
