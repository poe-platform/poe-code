import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI keeps inactive CMYK alpha channels,
// but includes the type's Alpha suffix only when alpha is active.

    it.each([
        { space: "CMYK", alpha: "Discrete", expected: "ColorSeparation|cmyka 5.0" },
        { space: "CMYK", alpha: "Deactivate", expected: "ColorSeparation|cmyka 5.0" },
        { space: "CMYK", alpha: "On", expected: "ColorSeparationAlpha|cmyka 5.0" },
        { space: "CMYK", alpha: "Off", expected: "ColorSeparation|cmyk  4.0" },
        { space: "sRGB", alpha: "Discrete", expected: "PaletteAlpha|srgba 4.0" },
        { space: "sRGB", alpha: "Deactivate", expected: "PaletteAlpha|srgba 4.0" },
        { space: "sRGB", alpha: "On", expected: "PaletteAlpha|srgba 4.0" },
        { space: "sRGB", alpha: "Off", expected: "Palette|srgb  3.0" }
    ])(`sync: reports $space type and channels with $alpha alpha`, async ({ space, alpha, expected }) => {
        const argv = ["xc:#123456", "-colorspace", space, "-alpha", alpha, "-format", "%[type]|%[channels]", "info:"];

        const result = runMagickCliSync(argv, new Map());
        expect({ ...result }).toEqual({ exitCode: 0, stdout: expected, stderr: "" });
    });
