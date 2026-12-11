import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI, with input and palette in the same colorspace.

    for (const [space, red, rgba] of [
        ["DisplayP3", "b0", "be429aff"], ["Adobe98", "a6", "be429aff"],
        ["ProPhoto", "9b", "be429aff"], ["Gray", "63", "636363ff"],
    ]) {
        for (const output of ["space", "red", "rgba"]) it.each(["none", "FloydSteinberg", "Riemersma"])(`sync: replaces ${space} samples for ${output} using %s dithering`, async dither => {

            const files = new Map<string, Uint8Array>();
            const argv = ["(", "xc:#be429a", "-colorspace", space!, "-write", "mpr:p", "+delete", ")",
                "xc:#34a05c", "-colorspace", space!, "-dither", dither, "-remap", "mpr:p",
                ...(output === "space" ? ["-format", "%[colorspace]", "info:/out"]
                    : output === "red" ? ["-channel", "R", "-separate", "-depth", "8", "gray:/out"]
                    : ["-colorspace", "sRGB", "-depth", "8", "rgba:/out"])];

            const result = runMagickCliSync(argv, files);
            expect(result.exitCode).toBe(0);
            expect(result.stderr).toBe("");
            const bytes = files.get("/out")!;
            expect(Buffer.from(bytes).toString(output === "space" ? "utf8" : "hex"))
                .toBe(output === "space" ? space : output === "red" ? red : rgba);
        });
    }
