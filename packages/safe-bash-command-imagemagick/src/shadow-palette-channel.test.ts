import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI: shadows drop the palette index channel.

    it.each([
        { palette: true, sigma: 0, expected: "DirectClass sRGB Alpha|srgba 4.0" },
        { palette: true, sigma: 1, expected: "DirectClass sRGB Alpha|srgba 4.0" },
        { palette: false, sigma: 0, expected: "DirectClass sRGB Alpha|srgba 4.0" },
        { palette: false, sigma: 1, expected: "DirectClass sRGB Alpha|srgba 4.0" },
        { palette: true, sigma: undefined, expected: "PseudoClass sRGB Alpha|srgba 5.0" },
    ])(`sync: reports native shadow class and channels (palette=$palette, sigma=$sigma)`, async ({ palette, sigma, expected }) => {

        const files = new Map<string, Uint8Array>();
        const argv = ["xc:#50609080", ...(palette ? ["-type", "PaletteAlpha"] : []),
            "-background", "#d04020", ...(sigma === undefined ? [] : ["-shadow", `80x${sigma}+0+0`]),
            "-format", "%r|%[channels]", "info:/out"];

        const stderr = "";
        const result = runMagickCliSync(argv, files);
        expect(result.exitCode, stderr || (typeof result.stderr === "string" ? result.stderr : "")).toBe(0);
        const output = files.get("/out")!;
        expect(new TextDecoder().decode(output)).toBe(expected);
    });
