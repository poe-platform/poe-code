import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: detected Palette type is independent of storage class.

    it.each([
        { options: [], expected: "PseudoClass sRGB |1|Palette" },
        { options: ["-raise", "1"], expected: "DirectClass sRGB |5|Palette" },
        { options: ["+raise", "1"], expected: "DirectClass sRGB |5|Palette" },
    ])(`sync: reports indexed storage after $options`, async ({ options, expected }) => {
        const args = ["-size", "5x5", "xc:#406496", "-colors", "2", ...options,
            "-format", "%r|%k|%[type]", "info:"];

        const result = runConvertCliSync(args, new Map());
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        expect(result.stdout).toBe(expected);
    });
