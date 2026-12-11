import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

    it.each([
        { options: ["-interpolate", "nearest"], format: "%[hex:p{0.6,0.6}]", expected: "800000008000" },
        { options: ["-interpolate", "integer"], format: "%[pixel:p{0.6,0.6}]", expected: "srgb(255,0,0)" },
        { options: ["-interpolate", "integer"], format: "%[fx:p{0.6,0.6}.r]", expected: "1" },
        { options: ["-interpolate", "bilinear"], format: "%[hex:p{0.6,0.6}]", expected: "B33300004CCD" },
        { options: ["-interpolate", "integer", "+interpolate"], format: "%[hex:p{0.6,0.6}]", expected: "B33300004CCD" },
    ])(`sync: formats $format with $options`, async ({ options, format, expected }) => {

        const args = ["-size", "3x3", "gradient:red-blue", ...options, "-format", format, "info:"];

        const result = runConvertCliSync(args, new Map());
        expect(result.exitCode).toBe(0);
        expect(result.stdout).toBe(expected);
    });
