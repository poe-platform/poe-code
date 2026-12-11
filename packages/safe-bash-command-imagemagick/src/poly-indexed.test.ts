import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI storage class, channels, and colorspace.

    it.each([
        { type: "Palette", reduction: ["-poly", ".5,1,.5,1"], expected: "DirectClass sRGB |srgb  3.0|sRGB" },
        { type: "PaletteAlpha", reduction: ["-poly", ".5,1,.5,1"], expected: "DirectClass sRGB Alpha|srgba 4.0|sRGB" },
        { type: "Palette", reduction: ["-evaluate-sequence", "Mean"], expected: "DirectClass sRGB |srgb  3.0|sRGB" },
        { type: "TrueColor", reduction: ["-poly", ".5,1,.5,1"], expected: "DirectClass sRGB |srgb  3.0|sRGB" },
    ])(`sync: returns direct color after $type $reduction`, async ({ type, reduction, expected }) => {
        const files = new Map<string, Uint8Array>();

        const args = ["xc:#2060b080", "xc:#c04020ed", "-type", type, ...reduction,
            "-format", "%r|%[channels]|%[colorspace]", "info:-"];
        let stdout = "";
        {
            const result = runMagickCliSync(args, files);
            expect(result.exitCode, result.stderr).toBe(0);
            stdout = result.stdout;
        }
        expect(stdout).toBe(expected);
    });
