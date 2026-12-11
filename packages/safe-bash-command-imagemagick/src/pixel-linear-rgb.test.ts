import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI reference output.

    it.each([
        { colorspace: "RGB", alpha: false, format: "%[pixel:p{0,0}]", expected: "rgb(0.303527%,0.699541%,1.2983%)" },
        { colorspace: "RGB", alpha: true, format: "%[pixel:p{0,0}]", expected: "rgba(0.303527%,0.699541%,1.2983%,1)" },
        { colorspace: "sRGB", alpha: false, format: "%[pixel:p{0,0}]", expected: "srgb(10,20,30)" },
        { colorspace: "sRGB", alpha: true, format: "%[pixel:p{0,0}]", expected: "srgba(10,20,30,1)" },
        { colorspace: "RGB", alpha: false, format: "%[fx:r] %[fx:g] %[fx:b]", expected: "0.00303527 0.00699541 0.012983" }
    ])(`sync: labels $colorspace alpha=$alpha $format`, async ({ colorspace, alpha, format, expected }) => {
        const argv = ["xc:#0a141e", "-colorspace", colorspace, ...(alpha ? ["-alpha", "on"] : []), "-format", format, "info:"];

        const result = runMagickCliSync(argv, new Map());
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        expect(result.stdout).toBe(expected);
    });
