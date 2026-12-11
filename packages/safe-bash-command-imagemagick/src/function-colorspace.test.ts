import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI reference RGBA8 bytes after conversion to sRGB.

    it.each([
        { space: "HSL", coefficients: "1,0", selection: [], expected: "20406080" },
        { space: "HSL", coefficients: "0.5,0", selection: [], expected: "1c281840" },
        { space: "HSL", coefficients: "0.5,0", selection: ["-channel", "A"], expected: "20406040" },
        { space: "Lab", coefficients: "1,0", selection: [], expected: "20406080" },
        { space: "Lab", coefficients: "0.5,0", selection: [], expected: "007db140" },
        { space: "Lab", coefficients: "0.5,0", selection: ["-channel", "A"], expected: "20406040" },
    ])(`sync: preserves $space Polynomial $coefficients with $selection`, async ({ space, coefficients, selection, expected }) => {
        const argv = ["xc:#20406080", "-colorspace", space, ...selection,
            "-function", "Polynomial", coefficients, "+channel", "-colorspace", "sRGB",
            "-depth", "8", "rgba:/out"];

        const files = new Map<string, Uint8Array>();

        const result = runMagickCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        const output = Buffer.from(files.get("/out")!).toString("hex");
        expect(output).toBe(expected);
    });
