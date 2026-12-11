import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Storage classes from ImageMagick 7.1.2-35 Q16-HDRI, including the trailing spaces.

it.each([
    {
        name: "palette pair",
        inputs: ["xc:red", "xc:blue", "-type", "Palette"], count: "1",
        expected: "PseudoClass sRGB |DirectClass sRGB |PseudoClass sRGB |"
    },
    {
        name: "two inserted frames",
        inputs: ["(", "-size", "1x1", "xc:#123456", "-type", "Palette", ")", "(", "-size", "1x1", "xc:#432189", "-type", "Palette", ")"], count: "2",
        expected: "PseudoClass sRGB |DirectClass sRGB |DirectClass sRGB |PseudoClass sRGB |"
    },
    {
        name: "palette alpha",
        inputs: ["(", "-size", "1x1", "xc:#123456", "-type", "PaletteAlpha", ")", "(", "-size", "1x1", "xc:#432189", "-type", "PaletteAlpha", ")"], count: "1",
        expected: "PseudoClass sRGB Alpha|DirectClass sRGB Alpha|PseudoClass sRGB Alpha|"
    },
    {
        name: "no inserted frames",
        inputs: ["xc:#123456", "xc:#432189", "-type", "Palette"], count: "0",
        expected: "PseudoClass sRGB |PseudoClass sRGB |"
    },
    {
        name: "true color pair",
        inputs: ["xc:#123456", "xc:#432189", "-type", "TrueColor"], count: "1",
        expected: "DirectClass sRGB |DirectClass sRGB |DirectClass sRGB |"
    },
    {
        name: "single palette source",
        inputs: ["xc:#123456", "-type", "Palette"], count: "2",
        expected: "PseudoClass sRGB |PseudoClass sRGB |"
    }
])(`reports morph storage classes for $name (sync)`, async ({ inputs, count, expected }) => {
    const files = new Map<string, Uint8Array>();

    const args = [...inputs, "-morph", count, "-format", "%r|", "info:/out"];

    const stderr = "";
    const result = runMagickCliSync(args, files);
    expect(result.exitCode, stderr).toBe(0);
    expect(new TextDecoder().decode(files.get("/out"))).toBe(expected);
});
