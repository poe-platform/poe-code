import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

    it.each([
        { input: ["-type", "Grayscale", "input.ppm"], expected: "Grayscale|srgb(255,0,0);" },
        { input: ["-type", "Grayscale", "xc:red"], expected: "Grayscale|srgb(255,0,0);" },
        { input: ["xc:red", "-write", "mpr:a", "+delete", "-type", "Grayscale", "mpr:a"], expected: "Grayscale|srgb(255,0,0);" },
        { input: ["-type", "Grayscale", "xc:red", "xc:blue"], expected: "Grayscale|srgb(255,0,0);Grayscale|srgb(0,0,255);" },
        { input: ["xc:red", "-type", "Grayscale", "+delete", "xc:blue"], expected: "Grayscale|srgb(0,0,255);" },
        { input: ["-type", "Grayscale", "-type", "TrueColor", "xc:red"], expected: "Palette|srgb(255,0,0);" },
        { input: ["xc:red", "-type", "Grayscale"], format: "%[type]", expected: "Grayscale" },
    ])(`retains the requested input type without converting pixels (sync): $input`, async ({ input, format, expected }) => {
        const fixture = new TextEncoder().encode("P3\n1 1\n255\n255 0 0\n");
        const files = new Map([["input.ppm", fixture]]);

        const args = [...input, "-format", format ?? "%[type]|%[pixel:p{0,0}];", "info:"];
        let stdout = "", stderr = "";
        {
            const result = runMagickCliSync(args, files);
            expect(result.exitCode).toBe(0);
            stdout = result.stdout;
            stderr = result.stderr;
        }
        expect(stderr).toBe("");
        expect(stdout).toBe(expected);
    });
