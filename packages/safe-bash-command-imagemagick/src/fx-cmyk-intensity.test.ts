import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI, including unchanged channel and sRGB controls.

    it.each([
        { colorspace: ["-colorspace", "CMYK"], expected: "0.404836|0.404836|0.0828729|0.541436|0" },
        { colorspace: [], expected: "0.42245|0.42245|0.65098|0.32549|0.709804" },
    ])(`sync: reads FX intensity from working channels $colorspace`, async ({ colorspace, expected }) => {
        const args = ["xc:#a653b580", ...colorspace, "-format", "%[fx:intensity]|%[fx:p{0,0}.intensity]|%[fx:r]|%[fx:g]|%[fx:b]", "info:"];

        const result = runConvertCliSync(args, new Map());
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        expect(result.stdout).toBe(expected);
    });
